import { createHash, createHmac, randomBytes, timingSafeEqual, X509Certificate } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { REMOTE_PROFILES, type PairedDevice, type RemoteProfile } from '@shared/remote';

/** Grava com permissão só do dono (0600) e troca atômica. */
export function writePrivate(file: string, content: string): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* Windows: ACL do perfil do usuário */ }
}

// ---------------------------------------------------------------------------------------------
// Certificado autoassinado (decisão D1): gerado uma vez por instalação, fica em userData.

export interface TlsMaterial { key: string; cert: string; fingerprint: string }

const TlsSchema = z.object({ key: z.string(), cert: z.string() });

export function certFingerprint(certPem: string): string {
  return new X509Certificate(certPem).fingerprint256.toUpperCase();
}

/**
 * Validade de 2 anos e SAN com os IPs da rede: o iOS recusa certificado de servidor com mais de 825 dias
 * ou sem SAN, mesmo depois de a pessoa aceitar o aviso.
 */
export async function ensureTls(file: string, commonName: string, ips: string[] = []): Promise<TlsMaterial> {
  if (existsSync(file)) {
    try {
      const saved = TlsSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
      const x = new X509Certificate(saved.cert);
      if (new Date(x.validTo).getTime() > Date.now() + 7 * 86_400_000) return { ...saved, fingerprint: certFingerprint(saved.cert) };
    } catch { /* arquivo inválido: gera de novo */ }
  }
  const { generate } = await import('selfsigned');
  const notAfter = new Date(Date.now() + 730 * 86_400_000);
  const pems = await generate([{ name: 'commonName', value: commonName.slice(0, 60) || 'DevFusion' }, { name: 'organizationName', value: 'DevFusion (rede local)' }], {
    keyType: 'ec', curve: 'P-256', algorithm: 'sha256', notAfterDate: notAfter,
    extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true }, { name: 'extKeyUsage', serverAuth: true },
      { name: 'subjectAltName', altNames: [{ type: 2, value: 'localhost' }, ...[...new Set(['127.0.0.1', ...ips])].map((ip) => ({ type: 7 as const, ip }))] }],
  });
  writePrivate(file, JSON.stringify({ key: pems.private, cert: pems.cert }));
  return { key: pems.private, cert: pems.cert, fingerprint: certFingerprint(pems.cert) };
}

// ---------------------------------------------------------------------------------------------
// Aparelhos pareados: o token é `<id>.<segredo>`; só o SHA-256 do segredo é guardado.

const DeviceSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/), name: z.string(), profile: z.enum(REMOTE_PROFILES),
  hash: z.string().regex(/^[a-f0-9]{64}$/), createdAt: z.string(), lastSeenAt: z.string().nullable(),
});
type StoredDevice = z.infer<typeof DeviceSchema>;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

export class DeviceStore {
  private devices: StoredDevice[];
  private lastSeenSaved = new Map<string, number>();

  constructor(private readonly file: string, private readonly now: () => number = Date.now) {
    this.devices = this.load();
  }

  list(): PairedDevice[] {
    return this.devices.map(({ hash: _h, ...d }) => d);
  }

  get(id: string): PairedDevice | null {
    return this.list().find((d) => d.id === id) ?? null;
  }

  /** Cria o aparelho e devolve o token (mostrado uma vez; não é guardado). */
  issue(name: string, profile: RemoteProfile): { device: PairedDevice; token: string } {
    const id = randomBytes(8).toString('hex');
    const secret = randomBytes(32).toString('base64url');
    const d: StoredDevice = { id, name: cleanName(name), profile, hash: sha256(secret), createdAt: new Date(this.now()).toISOString(), lastSeenAt: null };
    this.devices.push(d);
    this.save();
    const { hash: _h, ...device } = d;
    return { device, token: `${id}.${secret}` };
  }

  /** Confere o token em tempo constante. Atualiza o "último acesso" no máximo a cada minuto. */
  verify(token: string | null | undefined): PairedDevice | null {
    if (!token) return null;
    const m = /^([a-f0-9]{16})\.([A-Za-z0-9_-]{43})$/.exec(token);
    if (!m) return null;
    const d = this.devices.find((x) => x.id === m[1]);
    if (!d) return null;
    const a = Buffer.from(sha256(m[2]!), 'hex');
    const b = Buffer.from(d.hash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    const t = this.now();
    if ((this.lastSeenSaved.get(d.id) ?? 0) < t - 60_000) {
      d.lastSeenAt = new Date(t).toISOString();
      this.lastSeenSaved.set(d.id, t);
      this.save();
    }
    const { hash: _h, ...device } = d;
    return device;
  }

  revoke(id: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== id);
    if (this.devices.length === before) return false;
    this.save();
    return true;
  }

  private load(): StoredDevice[] {
    try { return z.array(DeviceSchema).parse(JSON.parse(readFileSync(this.file, 'utf8'))); } catch { return []; }
  }

  private save(): void { writePrivate(this.file, JSON.stringify(this.devices, null, 2)); }
}

export function cleanName(name: string): string {
  const s = name.replace(/[\u0000-\u001f<>"'`]/g, '').trim().slice(0, 40);
  return s || 'Aparelho';
}

// ---------------------------------------------------------------------------------------------
// Pareamento: código de uso único, 2 minutos, trava após 5 erros seguidos.

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // sem 0/O e 1/I
export const PAIR_TTL_MS = 2 * 60_000;
export const PAIR_MAX_FAILURES = 5;
export const PAIR_LOCK_MS = 5 * 60_000;

export function newPairCode(): string {
  const bytes = randomBytes(8);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/**
 * Prova do pareamento entre computadores: HMAC do código com a impressão digital do certificado que o
 * cliente viu. Um intermediário com outro certificado não consegue gerar a prova certa sem saber o código.
 */
export function pairProof(code: string, fingerprint: string): string {
  return createHmac('sha256', code.toUpperCase()).update(fingerprint.toUpperCase()).digest('hex');
}

export type PairAttempt = { ok: true; profile: RemoteProfile } | { ok: false; reason: 'locked' | 'expired' | 'wrong' };

export class PairingManager {
  private offer: { code: string; profile: RemoteProfile; expiresAt: number } | null = null;
  private failures = 0;
  private lockedUntil = 0;

  constructor(private readonly now: () => number = Date.now) {}

  start(profile: RemoteProfile): { code: string; profile: RemoteProfile; expiresAt: number } {
    this.offer = { code: newPairCode(), profile, expiresAt: this.now() + PAIR_TTL_MS };
    return this.offer;
  }

  current(): { code: string; profile: RemoteProfile; expiresAt: number } | null {
    if (this.offer && this.offer.expiresAt <= this.now()) this.offer = null;
    return this.offer;
  }

  cancel(): void { this.offer = null; }

  /** `check` confere o código (ou a prova HMAC) contra a oferta atual. Acertar consome a oferta. */
  attempt(check: (code: string) => boolean, profile: RemoteProfile): PairAttempt {
    const t = this.now();
    if (t < this.lockedUntil) return { ok: false, reason: 'locked' };
    const o = this.current();
    if (!o) return { ok: false, reason: 'expired' };
    if (o.profile !== profile || !check(o.code)) {
      this.failures += 1;
      if (this.failures >= PAIR_MAX_FAILURES) { this.lockedUntil = t + PAIR_LOCK_MS; this.failures = 0; this.offer = null; }
      return { ok: false, reason: 'wrong' };
    }
    this.failures = 0;
    this.offer = null;
    return { ok: true, profile: o.profile };
  }
}

/** Comparação em tempo constante de strings (códigos e provas). */
export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}
