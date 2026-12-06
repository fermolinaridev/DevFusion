import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:https';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { networkInterfaces } from 'node:os';
import type { Duplex } from 'node:stream';
import { join } from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';
import { IPC, IPC_CHANNELS, type IpcChannel, type IpcEvent } from '@shared/ipcChannels';
import type { IpcResult } from '@shared/ipcContracts';
import {
  isPrivateAddress, READ_ONLY_CHANNELS, remoteAllowed,
  type PairedDevice, type PhoneState, type RemoteAccessSettings, type RemoteConnection, type RemoteProfile,
} from '@shared/remote';
import type { Logger } from '../logging/logger';
import { remoteCaller } from './caller';
import { cleanName, DeviceStore, ensureTls, PairingManager, pairProof, safeEqual, type TlsMaterial } from './credentials';

export const COOKIE = 'dfr';
const PHONE_BODY_LIMIT = 16 * 1024;
const WS_MAX_PAYLOAD = 24 * 1024 * 1024;
/** Cliente lento demais: a fila passou disso e a conexão é fechada (ele reconecta e recarrega). */
const WS_MAX_BUFFERED = 16 * 1024 * 1024;
const CONFIRM_TIMEOUT_MS = 5 * 60_000;
const AUTH_FAIL_WINDOW_MS = 60_000;
const AUTH_FAIL_MAX = 20;
const AUTH_BLOCK_MS = 5 * 60_000;

export interface RemoteServerDeps {
  /** Pasta própria em userData (certificado e aparelhos). */
  dir: string;
  settings: () => RemoteAccessSettings;
  /** Roteador IPC já existente (allowlist de canais + validação Zod + handlers). */
  dispatch: (channel: IpcChannel, arg: unknown) => Promise<IpcResult<unknown>>;
  currentOrchestrator: () => Record<string, unknown>;
  phoneState: () => Promise<PhoneState>;
  /** Converte um evento para o que o celular pode ver (null = não envia). */
  phoneEvent: (event: IpcEvent, payload: unknown) => { event: string; payload: unknown } | null;
  audit: (action: string, target: string | null, metadata: Record<string, unknown>) => void;
  onChange: () => void;
  log: Logger;
  web: { html: string; js: string; css: string };
  qr: (text: string) => Promise<string | null>;
  /** Endereços para escutar. Padrão: IPv4 privados das interfaces de rede. */
  bindAddresses?: () => string[];
  now?: () => number;
}

interface Conn extends RemoteConnection {
  id: string;
  send: (event: string, payload: unknown) => void;
  close: (revoked?: boolean) => void;
  kind: 'ws' | 'sse';
  pendingConfirms: Map<string, (ok: boolean) => void>;
}

export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(networkInterfaces())) for (const i of list ?? []) {
    if (i.family === 'IPv4' && !i.internal && isPrivateAddress(i.address) && !i.address.startsWith('169.254.')) out.push(i.address);
  }
  return [...new Set(out)].sort();
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

/**
 * Servidor do acesso pela rede de casa (Fase 10). Só sobe com a opção ligada, só escuta em endereços
 * privados e recusa conexões de fora deles. Toda chamada passa pela allowlist do perfil e depois pelo
 * mesmo roteador da IPC local.
 */
export class RemoteServer {
  readonly devices: DeviceStore;
  readonly pairing: PairingManager;
  private tls: TlsMaterial | null = null;
  private servers = new Map<string, Server>();
  private wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD });
  private conns = new Map<string, Conn>();
  private error: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private authFails = new Map<string, { n: number; since: number; blockedUntil: number }>();
  private readonly now: () => number;
  private starting: Promise<void> | null = null;

  constructor(private readonly d: RemoteServerDeps) {
    this.now = d.now ?? Date.now;
    this.devices = new DeviceStore(join(d.dir, 'devices.json'), this.now);
    this.pairing = new PairingManager(this.now);
  }

  // ------------------------------------------------------------------ ciclo de vida

  /** Liga, desliga ou ajusta as portas conforme a configuração. */
  async sync(): Promise<void> {
    if (this.starting) await this.starting;
    this.starting = this.doSync().finally(() => { this.starting = null; });
    return this.starting;
  }

  private async doSync(): Promise<void> {
    const s = this.d.settings();
    if (!s.enabled) { await this.stop(); return; }
    const wanted = new Set((this.d.bindAddresses ?? lanAddresses)().filter(isPrivateAddress));
    if (!this.tls) this.tls = await ensureTls(join(this.d.dir, 'tls.json'), s.deviceName, [...wanted]);
    for (const [key, srv] of this.servers) {
      const [addr, port] = key.split('|');
      if (!wanted.has(addr!) || Number(port) !== s.port) { srv.close(); this.servers.delete(key); }
    }
    const errors: string[] = [];
    for (const addr of wanted) {
      const key = `${addr}|${s.port}`;
      if (this.servers.has(key)) continue;
      try { this.servers.set(key, await this.listen(addr, s.port)); }
      catch (e) { errors.push(`${addr}:${s.port}: ${(e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? 'porta em uso' : (e as Error).message}`); }
    }
    this.error = wanted.size === 0 ? 'Nenhuma rede local encontrada (Wi-Fi ou cabo).' : errors.length ? `Não foi possível escutar em ${errors.join('; ')}` : null;
    if (!this.timer) { this.timer = setInterval(() => { void this.sync().catch((e) => this.d.log.error('Acesso remoto: falha ao atualizar endereços', e)); }, 30_000); this.timer.unref(); }
    this.d.onChange();
  }

  async stop(): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    for (const c of [...this.conns.values()]) c.close();
    this.conns.clear();
    await Promise.all([...this.servers.values()].map((s) => new Promise<void>((r) => { s.close(() => r()); s.closeAllConnections?.(); })));
    const had = this.servers.size > 0;
    this.servers.clear();
    this.pairing.cancel();
    this.error = null;
    if (had) this.d.onChange();
  }

  private listen(addr: string, port: number): Promise<Server> {
    const tls = this.tls!;
    const srv = createServer({ key: tls.key, cert: tls.cert, minVersion: 'TLSv1.2' }, (req, res) => { void this.handle(req, res).catch((e) => { this.d.log.error('Acesso remoto: erro na requisição', e); if (!res.headersSent) this.json(res, 500, { error: 'Erro interno' }); else res.end(); }); });
    srv.headersTimeout = 15_000;
    srv.requestTimeout = 30_000;
    srv.on('connection', (sock: import('node:net').Socket) => { if (!isPrivateAddress(sock.remoteAddress ?? '')) { this.d.log.warn('Acesso remoto: conexão de fora da rede local recusada'); sock.destroy(); } });
    srv.on('upgrade', (req, sock, head) => this.upgrade(req, sock, head));
    srv.on('tlsClientError', () => undefined);
    return new Promise((resolve, reject) => {
      srv.once('error', reject);
      srv.listen(port, addr, () => { srv.off('error', reject); srv.on('error', (e) => this.d.log.error('Acesso remoto: erro no servidor', e)); resolve(srv); });
    });
  }

  // ------------------------------------------------------------------ estado

  listening(): string[] { return [...this.servers.keys()].map((k) => k.split('|')[0]!); }
  fingerprint(): string | null { return this.tls?.fingerprint ?? null; }
  lastError(): string | null { return this.error; }
  connections(): RemoteConnection[] { return [...this.conns.values()].map(({ deviceId, name, profile, address, since }) => ({ deviceId, name, profile, address, since })); }

  pairingUrls(): string[] {
    const port = this.d.settings().port;
    const lan = this.listening().filter((a) => a !== '127.0.0.1');
    return (lan.length ? lan : this.listening()).map((a) => `https://${a}:${port}`);
  }

  revoke(id: string): boolean {
    const ok = this.devices.revoke(id);
    for (const c of [...this.conns.values()]) if (c.deviceId === id) c.close(true);
    if (ok) { this.d.audit('remote.revoke', id, {}); this.d.onChange(); }
    return ok;
  }

  disconnectAll(): void {
    for (const c of [...this.conns.values()]) c.close();
    this.d.audit('remote.disconnect-all', null, {});
    this.d.onChange();
  }

  /** Repassa um evento do app para quem está conectado (celular só recebe a versão resumida). */
  broadcast(event: IpcEvent, payload: unknown): void {
    if (this.conns.size === 0) return;
    let phone: { event: string; payload: unknown } | null | undefined;
    for (const c of this.conns.values()) {
      if (c.profile === 'computador') c.send(event, payload);
      else {
        if (phone === undefined) phone = this.d.phoneEvent(event, payload);
        if (phone) c.send(phone.event, phone.payload);
      }
    }
  }

  // ------------------------------------------------------------------ chamadas

  private async call(device: PairedDevice, conn: Conn | null, channelRaw: unknown, arg: unknown): Promise<IpcResult<unknown>> {
    if (typeof channelRaw !== 'string' || !(IPC_CHANNELS as readonly string[]).includes(channelRaw)) return { ok: false, error: { code: 'INVALID_ARGUMENT', message: 'Canal desconhecido' } };
    const channel = channelRaw as IpcChannel;
    const decision = remoteAllowed(device.profile, channel, arg, { orchestrator: this.d.currentOrchestrator() });
    if (!decision.ok) {
      this.d.audit('remote.blocked', device.name, { channel, profile: device.profile });
      return { ok: false, error: { code: 'REMOTE_BLOCKED', message: decision.reason } };
    }
    // O controle de fluxo do terminal fica com a janela local; o remoto é limitado pela fila do socket.
    if (channel === IPC.terminalAck) return { ok: true, data: undefined };
    if (!READ_ONLY_CHANNELS.has(channel)) this.d.audit('remote.call', device.name, { channel, profile: device.profile });
    const confirm = (title: string, message: string, details: string[], okLabel: string): Promise<boolean> => {
      if (!conn || conn.kind !== 'ws') return Promise.resolve(false);
      return this.askConfirm(conn, title, message, details, okLabel);
    };
    return remoteCaller.run({ deviceId: device.id, name: device.name, profile: device.profile, confirm }, () => this.d.dispatch(channel, arg));
  }

  private askConfirm(conn: Conn, title: string, message: string, details: string[], okLabel: string): Promise<boolean> {
    const id = randomBytes(8).toString('hex');
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { conn.pendingConfirms.delete(id); resolve(false); }, CONFIRM_TIMEOUT_MS);
      conn.pendingConfirms.set(id, (ok) => { clearTimeout(timer); conn.pendingConfirms.delete(id); resolve(ok); });
      conn.send('__confirm', { id, title, message, details, okLabel });
    });
  }

  // ------------------------------------------------------------------ HTTP (celular + pareamento)

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const ip = req.socket.remoteAddress ?? '';
    const url = new URL(req.url ?? '/', 'https://devfusion.local');
    const path = url.pathname;
    if (req.method === 'GET' && (path === '/' || path === '/pair')) return this.send(res, 200, 'text/html; charset=utf-8', this.d.web.html);
    if (req.method === 'GET' && path === '/app.js') return this.send(res, 200, 'text/javascript; charset=utf-8', this.d.web.js);
    if (req.method === 'GET' && path === '/app.css') return this.send(res, 200, 'text/css; charset=utf-8', this.d.web.css);
    if (path.startsWith('/api/')) {
      if (this.isBlocked(ip)) return this.json(res, 429, { error: 'Muitas tentativas. Espere alguns minutos.' });
      if (req.method === 'POST') {
        if (!this.sameOrigin(req) && path !== '/api/pair-computer') return this.json(res, 403, { error: 'Origem não permitida' });
        if (req.headers['x-devfusion'] !== '1') return this.json(res, 403, { error: 'Cabeçalho ausente' });
      }
      if (req.method === 'POST' && path === '/api/pair') return this.pairPhone(req, res, ip);
      if (req.method === 'POST' && path === '/api/pair-computer') return this.pairComputer(req, res, ip);
      const device = this.devices.verify(readCookie(req.headers.cookie, COOKIE));
      if (!device || device.profile !== 'celular') { this.authFailed(ip); return this.json(res, 401, { error: 'Aparelho não pareado' }); }
      if (req.method === 'GET' && path === '/api/state') return this.json(res, 200, await this.d.phoneState());
      if (req.method === 'GET' && path === '/api/events') return this.sse(req, res, device, ip);
      if (req.method === 'POST' && path === '/api/call') {
        const body = await readJson(req, PHONE_BODY_LIMIT);
        if (!body || typeof body !== 'object') return this.json(res, 400, { error: 'Pedido inválido' });
        const { channel, arg } = body as { channel?: unknown; arg?: unknown };
        return this.json(res, 200, await this.call(device, null, channel, arg));
      }
    }
    return this.send(res, 404, 'text/plain; charset=utf-8', 'Não encontrado');
  }

  private async pairPhone(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
    const body = (await readJson(req, PHONE_BODY_LIMIT)) as { code?: unknown; name?: unknown } | null;
    const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
    const r = this.pairing.attempt((c) => safeEqual(c, code), 'celular');
    if (!r.ok) return this.pairFailed(res, ip, r.reason);
    const { device, token } = this.devices.issue(typeof body?.name === 'string' ? body.name : 'Celular', 'celular');
    this.d.audit('remote.pair', device.name, { profile: 'celular' });
    this.d.log.info('Acesso remoto: celular pareado', { device: device.name });
    this.d.onChange();
    res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=31536000`);
    return this.json(res, 200, { ok: true, machine: this.d.settings().deviceName });
  }

  private async pairComputer(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
    const body = (await readJson(req, PHONE_BODY_LIMIT)) as { proof?: unknown; name?: unknown } | null;
    const proof = typeof body?.proof === 'string' ? body.proof : '';
    const fp = this.tls!.fingerprint;
    const r = this.pairing.attempt((c) => safeEqual(pairProof(c, fp), proof), 'computador');
    if (!r.ok) return this.pairFailed(res, ip, r.reason);
    const { device, token } = this.devices.issue(typeof body?.name === 'string' ? body.name : 'Computador', 'computador');
    this.d.audit('remote.pair', device.name, { profile: 'computador' });
    this.d.log.info('Acesso remoto: computador pareado', { device: device.name });
    this.d.onChange();
    return this.json(res, 200, { ok: true, token, machine: this.d.settings().deviceName });
  }

  private pairFailed(res: ServerResponse, ip: string, reason: 'locked' | 'expired' | 'wrong'): void {
    this.authFailed(ip);
    this.d.log.warn('Acesso remoto: pareamento recusado', { reason });
    const msg = reason === 'locked' ? 'Pareamento travado por 5 minutos depois de vários códigos errados.' : reason === 'expired' ? 'Código expirado ou inexistente. Gere outro na máquina.' : 'Código errado.';
    this.json(res, reason === 'locked' ? 429 : 403, { ok: false, error: msg });
    if (reason === 'locked') this.d.onChange();
  }

  private sse(req: IncomingMessage, res: ServerResponse, device: PairedDevice, ip: string): void {
    res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': ok\n\n');
    const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
    const conn = this.addConn(device, ip, 'sse', (event, payload) => { res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`); }, () => { res.end(); });
    req.on('close', () => { clearInterval(ping); this.dropConn(conn.id); });
  }

  // ------------------------------------------------------------------ WebSocket (computador)

  private upgrade(req: IncomingMessage, sock: Duplex, head: Buffer): void {
    const ip = req.socket.remoteAddress ?? '';
    const path = new URL(req.url ?? '/', 'https://devfusion.local').pathname;
    const reject = (code: number, text: string) => { sock.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\n\r\n`); sock.destroy(); };
    if (path !== '/ws') return reject(404, 'Not Found');
    if (this.isBlocked(ip)) return reject(429, 'Too Many Requests');
    const auth = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''))?.[1];
    const device = this.devices.verify(auth);
    if (!device || device.profile !== 'computador') { this.authFailed(ip); return reject(401, 'Unauthorized'); }
    this.wss.handleUpgrade(req, sock, head, (ws) => this.onSocket(ws, device, ip));
  }

  private onSocket(ws: WebSocket, device: PairedDevice, ip: string): void {
    const send = (event: string, payload: unknown) => {
      if (ws.readyState !== ws.OPEN) return;
      if (ws.bufferedAmount > WS_MAX_BUFFERED) { this.d.log.warn('Acesso remoto: cliente lento, conexão fechada', { device: device.name }); ws.close(1013, 'lento'); return; }
      ws.send(JSON.stringify({ t: 'event', event, payload }));
    };
    const conn = this.addConn(device, ip, 'ws', send, (revoked) => ws.close(revoked ? 4401 : 4000, revoked ? 'revogado' : 'desconectado'));
    this.d.audit('remote.connect', device.name, { profile: 'computador' });
    ws.send(JSON.stringify({ t: 'hello', machine: this.d.settings().deviceName }));
    ws.on('message', (raw) => {
      let msg: { t?: unknown; id?: unknown; channel?: unknown; arg?: unknown; ok?: unknown };
      try { msg = JSON.parse(String(raw)) as typeof msg; } catch { return; }
      if (msg.t === 'confirm-result' && typeof msg.id === 'string') { conn.pendingConfirms.get(msg.id)?.(msg.ok === true); return; }
      if (msg.t !== 'call' || typeof msg.id !== 'number') return;
      const id = msg.id;
      // Revogado depois de conectar: a próxima chamada já não passa.
      const current = this.devices.get(device.id);
      if (!current) { ws.close(4401, 'revogado'); return; }
      void this.call(current, conn, msg.channel, msg.arg)
        .catch((): IpcResult<unknown> => ({ ok: false, error: { code: 'INTERNAL', message: 'Erro interno' } }))
        .then((result) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ t: 'result', id, result })); });
    });
    ws.on('close', () => { for (const r of conn.pendingConfirms.values()) r(false); this.dropConn(conn.id); this.d.audit('remote.disconnect', device.name, {}); });
    ws.on('error', () => undefined);
  }

  private addConn(device: PairedDevice, ip: string, kind: 'ws' | 'sse', send: Conn['send'], close: (revoked?: boolean) => void): Conn {
    const id = randomBytes(8).toString('hex');
    const conn: Conn = { id, deviceId: device.id, name: device.name, profile: device.profile as RemoteProfile, address: ip.replace(/^::ffff:/, ''), since: new Date(this.now()).toISOString(), send, close, kind, pendingConfirms: new Map() };
    this.conns.set(id, conn);
    this.d.log.info('Acesso remoto: conectado', { device: device.name, profile: device.profile });
    this.d.onChange();
    return conn;
  }

  private dropConn(id: string): void {
    if (this.conns.delete(id)) this.d.onChange();
  }

  // ------------------------------------------------------------------ utilitários

  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    return typeof origin === 'string' && typeof req.headers.host === 'string' && origin === `https://${req.headers.host}`;
  }

  private authFailed(ip: string): void {
    const t = this.now();
    const f = this.authFails.get(ip);
    if (!f || t - f.since > AUTH_FAIL_WINDOW_MS) { this.authFails.set(ip, { n: 1, since: t, blockedUntil: 0 }); return; }
    f.n += 1;
    if (f.n >= AUTH_FAIL_MAX) { f.blockedUntil = t + AUTH_BLOCK_MS; this.d.log.warn('Acesso remoto: endereço bloqueado por tentativas demais'); }
  }

  private isBlocked(ip: string): boolean { return (this.authFails.get(ip)?.blockedUntil ?? 0) > this.now(); }

  private send(res: ServerResponse, status: number, type: string, body: string): void {
    res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type });
    res.end(body);
  }

  private json(res: ServerResponse, status: number, body: unknown): void { this.send(res, status, 'application/json; charset=utf-8', JSON.stringify(body)); }
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return null;
}

function readJson(req: IncomingMessage, limit: number): Promise<unknown> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { size += c.length; if (size > limit) { req.destroy(); resolve(null); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); } });
    req.on('error', () => resolve(null));
  });
}

export { cleanName };
