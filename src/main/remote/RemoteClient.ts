import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { connect as tlsConnect, type PeerCertificate, type TLSSocket } from 'node:tls';
import { z } from 'zod';
import WebSocket from 'ws';
import type { IpcChannel } from '@shared/ipcChannels';
import type { IpcResult } from '@shared/ipcContracts';
import type { KnownServer } from '@shared/remote';
import type { Logger } from '../logging/logger';
import { cleanName, pairProof, writePrivate } from './credentials';

const ServerSchema = z.object({
  id: z.string().regex(/^[a-f0-9]{16}$/), name: z.string(), address: z.string(), port: z.number().int(),
  fingerprint: z.string(), cert: z.string(), token: z.string(), pairedAt: z.string(),
});
type StoredServer = z.infer<typeof ServerSchema>;

export interface RemoteClientDeps {
  file: string;
  /** safeStorage do Electron (chaveiro do sistema). Sem ele o token não é guardado. */
  encrypt: (plain: string) => string;
  decrypt: (enc: string) => string;
  myName: () => string;
  log: Logger;
  onChange: () => void;
}

export interface RemoteSession {
  serverId: string;
  call: (channel: IpcChannel, arg: unknown) => Promise<IpcResult<unknown>>;
  close: () => void;
}

export interface SessionHandlers {
  onEvent: (event: string, payload: unknown) => void;
  onConfirm: (q: { title: string; message: string; details: string[]; okLabel: string }) => Promise<boolean>;
  /** Conexão caiu e não voltou. */
  onLost: (reason: string) => void;
  /** Reconectou depois de uma queda (a janela recarrega para pegar o estado novo). */
  onReconnected: () => void;
}

const CALL_TIMEOUT_MS = 6 * 60_000;

/** Lê o certificado que o servidor apresenta (sem confiar nele ainda). */
export function fetchPeerCert(address: string, port: number, timeoutMs = 8000): Promise<PeerCertificate> {
  return new Promise((resolve, reject) => {
    const sock = tlsConnect({ host: address, port, rejectUnauthorized: false, servername: undefined, timeout: timeoutMs }, () => {
      const cert = sock.getPeerCertificate(false);
      sock.end();
      if (!cert || !cert.raw) reject(new Error('A outra máquina não apresentou certificado.'));
      else resolve(cert);
    });
    sock.on('timeout', () => { sock.destroy(); reject(new Error('Sem resposta da outra máquina (confira o endereço, a porta e o firewall).')); });
    sock.on('error', (e) => reject(new Error(netMessage(e))));
  });
}

export function certToPem(raw: Buffer): string {
  return `-----BEGIN CERTIFICATE-----\n${raw.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;
}

function netMessage(e: unknown): string {
  const code = (e as NodeJS.ErrnoException).code;
  if (code === 'ECONNREFUSED') return 'Conexão recusada: o acesso remoto está ligado na outra máquina?';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'Máquina inalcançável: estão na mesma rede?';
  if (code === 'ETIMEDOUT') return 'Tempo esgotado: confira o endereço e o firewall da outra máquina.';
  if (code === 'ENOTFOUND') return 'Endereço não encontrado.';
  return (e as Error).message;
}

const CERT_CHANGED = 'O certificado da outra máquina mudou. Por segurança a conexão foi recusada; se você reinstalou o DevFusion lá, pareie de novo.';

/**
 * Conexão TLS fixada no certificado do pareamento: a impressão digital SHA-256 é conferida antes de
 * qualquer byte da aplicação (token incluído) sair. O nome/IP não é conferido porque o IP pode mudar.
 */
export function pinnedSocket(address: string, port: number, fingerprint: string, timeoutMs = 10_000): Promise<TLSSocket> {
  return new Promise((resolve, reject) => {
    const sock = tlsConnect({ host: address, port, rejectUnauthorized: false, timeout: timeoutMs, ALPNProtocols: ['http/1.1'] }, () => {
      const fp = sock.getPeerCertificate(false)?.fingerprint256?.toUpperCase();
      if (fp !== fingerprint.toUpperCase()) { sock.destroy(); reject(new Error(CERT_CHANGED)); return; }
      sock.setTimeout(0);
      resolve(sock);
    });
    sock.on('timeout', () => { sock.destroy(); reject(new Error('Sem resposta da outra máquina (confira o endereço, a porta e o firewall).')); });
    sock.once('error', (e) => reject(new Error(netMessage(e))));
  });
}

/**
 * Lado cliente (computador ↔ computador): guarda as máquinas pareadas e abre a conexão WSS usada pela
 * janela remota. O token fica cifrado pelo chaveiro do sistema e nunca chega ao renderer.
 */
export class RemoteClient {
  private servers: StoredServer[];
  private sessions = new Map<string, { close: () => void }>();

  constructor(private readonly d: RemoteClientDeps) {
    this.servers = this.load();
  }

  list(): KnownServer[] {
    return this.servers.map((s) => ({ id: s.id, name: s.name, address: s.address, port: s.port, fingerprint: s.fingerprint, pairedAt: s.pairedAt, connected: this.sessions.has(s.id) }));
  }

  get(id: string): KnownServer | null { return this.list().find((s) => s.id === id) ?? null; }

  /** Pareia com a outra máquina: prova HMAC do código ligada ao certificado visto. */
  async pair(address: string, port: number, code: string): Promise<KnownServer> {
    const peer = await fetchPeerCert(address, port);
    const cert = certToPem(peer.raw);
    const fingerprint = peer.fingerprint256.toUpperCase();
    const body = JSON.stringify({ proof: pairProof(code, fingerprint), name: this.d.myName() });
    const sock = await pinnedSocket(address, port, fingerprint);
    const res = await new Promise<{ status: number; json: { ok?: boolean; token?: string; machine?: string; error?: string } }>((resolve, reject) => {
      const req = request({ host: address, port, path: '/api/pair-computer', method: 'POST', createConnection: () => sock, timeout: 10_000, headers: { 'Content-Type': 'application/json', 'X-DevFusion': '1', 'Content-Length': String(Buffer.byteLength(body)) } }, (r) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => { try { resolve({ status: r.statusCode ?? 0, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }); } catch { reject(new Error('Resposta inválida da outra máquina.')); } });
      });
      req.on('timeout', () => req.destroy(new Error('Tempo esgotado.')));
      req.on('error', (e) => reject(new Error(netMessage(e))));
      req.end(body);
    });
    if (res.status !== 200 || !res.json.token) throw new Error(res.json.error ?? `A outra máquina recusou (HTTP ${res.status}).`);
    const existing = this.servers.find((s) => s.fingerprint === fingerprint);
    const entry: StoredServer = {
      id: existing?.id ?? randomBytes(8).toString('hex'), name: cleanName(res.json.machine ?? address), address, port, fingerprint, cert,
      token: this.d.encrypt(res.json.token), pairedAt: new Date().toISOString(),
    };
    this.servers = [...this.servers.filter((s) => s.id !== entry.id), entry];
    this.save();
    this.d.log.info('Acesso remoto: máquina pareada', { machine: entry.name });
    this.d.onChange();
    return this.get(entry.id)!;
  }

  forget(id: string): void {
    this.sessions.get(id)?.close();
    this.servers = this.servers.filter((s) => s.id !== id);
    this.save();
    this.d.onChange();
  }

  /** Abre a conexão; reconecta sozinho até 5 vezes depois de uma queda. */
  open(id: string, h: SessionHandlers): Promise<RemoteSession> {
    const s = this.servers.find((x) => x.id === id);
    if (!s) return Promise.reject(new Error('Máquina não encontrada.'));
    let token: string;
    try { token = this.d.decrypt(s.token); } catch { return Promise.reject(new Error('Não foi possível ler a chave desta máquina no chaveiro. Pareie de novo.')); }
    let ws: WebSocket | null = null;
    let closed = false;
    let seq = 0;
    let attempts = 0;
    let everOpened = false;
    const pending = new Map<number, (r: IpcResult<unknown>) => void>();
    const offline = (): IpcResult<unknown> => ({ ok: false, error: { code: 'REMOTE_OFFLINE', message: 'Sem conexão com a outra máquina.' } });

    const connectOnce = async (): Promise<void> => {
      const tlsSock = await pinnedSocket(s.address, s.port, s.fingerprint);
      return new Promise<void>((resolve, reject) => {
      const sock = new WebSocket(`wss://${s.address}:${s.port}/ws`, { createConnection: () => tlsSock, headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 10_000, maxPayload: 24 * 1024 * 1024 });
      ws = sock;
      sock.once('open', () => { attempts = 0; resolve(); });
      sock.once('unexpected-response', (_req, res) => {
        reject(new Error(res.statusCode === 401 ? 'Esta máquina não está mais pareada (foi revogada). Pareie de novo.' : `Recusado pela outra máquina (HTTP ${res.statusCode}).`));
        sock.terminate();
      });
      sock.once('error', (e) => reject(new Error(netMessage(e))));
      sock.on('message', (raw) => {
        let m: { t?: string; id?: unknown; result?: IpcResult<unknown>; event?: string; payload?: unknown };
        try { m = JSON.parse(String(raw)) as typeof m; } catch { return; }
        if (m.t === 'result' && typeof m.id === 'number') { pending.get(m.id)?.(m.result ?? offline()); pending.delete(m.id); return; }
        if (m.t !== 'event' || typeof m.event !== 'string') return;
        if (m.event === '__confirm') {
          const q = m.payload as { id: string; title: string; message: string; details: string[]; okLabel: string };
          void h.onConfirm(q).then((ok) => sock.readyState === sock.OPEN && sock.send(JSON.stringify({ t: 'confirm-result', id: q.id, ok })));
          return;
        }
        h.onEvent(m.event, m.payload);
      });
      sock.on('close', (code) => {
        for (const r of pending.values()) r(offline());
        pending.clear();
        if (closed || !everOpened) return;
        if (code === 4401) { stop('Esta máquina foi revogada na outra ponta.'); return; }
        if (code === 4000) { stop('A outra máquina encerrou a conexão (Desconectar ou acesso remoto desligado).'); return; }
        void retry();
      });
      });
    };

    const retry = async (): Promise<void> => {
      while (!closed && attempts < 5) {
        attempts += 1;
        await new Promise((r) => setTimeout(r, Math.min(8000, 1000 * 2 ** (attempts - 1))));
        if (closed) return;
        try { await connectOnce(); h.onReconnected(); return; } catch (e) { this.d.log.warn('Acesso remoto: reconexão falhou', { attempt: attempts, error: (e as Error).message }); }
      }
      if (!closed) stop('A conexão com a outra máquina caiu.');
    };

    const stop = (reason: string | null) => {
      if (closed) return;
      closed = true;
      ws?.close(1000);
      this.sessions.delete(id);
      this.d.onChange();
      if (reason) h.onLost(reason);
    };

    return connectOnce().then(() => {
      everOpened = true;
      this.sessions.set(id, { close: () => stop(null) });
      this.d.onChange();
      return {
        serverId: id,
        close: () => stop(null),
        call: (channel, arg) => new Promise<IpcResult<unknown>>((resolve) => {
          if (!ws || ws.readyState !== ws.OPEN) { resolve(offline()); return; }
          const n = ++seq;
          const timer = setTimeout(() => { pending.delete(n); resolve(offline()); }, CALL_TIMEOUT_MS);
          pending.set(n, (r) => { clearTimeout(timer); resolve(r); });
          ws.send(JSON.stringify({ t: 'call', id: n, channel, arg }));
        }),
      };
    });
  }

  closeAll(): void { for (const s of [...this.sessions.values()]) s.close(); }

  private load(): StoredServer[] {
    try { return z.array(ServerSchema).parse(JSON.parse(readFileSync(this.d.file, 'utf8'))); } catch { return []; }
  }

  private save(): void { writePrivate(this.d.file, JSON.stringify(this.servers, null, 2)); }
}
