import { createServer as netServer } from 'node:net';
import { request } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC, IPC_CHANNELS, IPC_EVENTS, type IpcChannel } from '../../src/shared/ipcChannels';
import type { IpcResult } from '../../src/shared/ipcContracts';
import { DEFAULT_ORCHESTRATOR } from '../../src/shared/orchestrator';
import { COMPUTER_BLOCKED, DEFAULT_REMOTE_ACCESS, isPrivateAddress, PHONE_CHANNELS, remoteAllowed, type PhoneState, type RemoteAccessSettings } from '../../src/shared/remote';
import { DeviceStore, PAIR_LOCK_MS, PAIR_MAX_FAILURES, PAIR_TTL_MS, PairingManager, pairProof } from '../../src/main/remote/credentials';
import { RemoteServer, readCookie } from '../../src/main/remote/RemoteServer';
import { RemoteClient } from '../../src/main/remote/RemoteClient';
import { remoteCaller } from '../../src/main/remote/caller';
import { createLogger } from '../../src/main/logging/logger';

const log = createLogger('test');
const orch = DEFAULT_ORCHESTRATOR as unknown as Record<string, unknown>;

describe('rede: só endereços privados', () => {
  it.each([
    ['192.168.0.10', true], ['10.1.2.3', true], ['172.16.0.1', true], ['172.31.255.255', true], ['127.0.0.1', true], ['169.254.1.1', true],
    ['::ffff:192.168.1.5', true], ['::1', true], ['fd12:3456::1', true], ['fe80::1%en0', true],
    ['8.8.8.8', false], ['172.32.0.1', false], ['172.15.0.1', false], ['100.64.0.1', false], ['::ffff:8.8.8.8', false], ['2001:4860::8888', false], ['999.1.1.1', false], ['', false], ['abc', false],
  ])('%s → %s', (addr, ok) => expect(isPrivateAddress(addr)).toBe(ok));
});

describe('permissões por perfil', () => {
  it('celular: só os canais de ver e de limite; todos os outros são recusados (R7)', () => {
    for (const ch of IPC_CHANNELS) {
      const arg = ch === IPC.settingsSet ? { key: 'weeklyBudget', value: { enabled: true, percent: 10 } } : undefined;
      expect(remoteAllowed('celular', ch, arg, { orchestrator: orch }).ok, ch).toBe(PHONE_CHANNELS.has(ch));
    }
    for (const ch of [IPC.terminalWrite, IPC.terminalReplay, IPC.agentStart, IPC.chatSend, IPC.editorRead, IPC.editorWrite, IPC.worktreesMerge, IPC.explorerList]) {
      expect(PHONE_CHANNELS.has(ch)).toBe(false);
    }
  });

  it('celular: no orquestrador só muda nível de gasto e Eco', () => {
    const ok = remoteAllowed('celular', IPC.settingsSet, { key: 'orchestrator', value: { ...DEFAULT_ORCHESTRATOR, spend: 'medio', eco: true } }, { orchestrator: orch });
    expect(ok.ok).toBe(true);
    const lead = remoteAllowed('celular', IPC.settingsSet, { key: 'orchestrator', value: { ...DEFAULT_ORCHESTRATOR, lead: 'codex' } }, { orchestrator: orch });
    expect(lead.ok).toBe(false);
    const roster = remoteAllowed('celular', IPC.settingsSet, { key: 'orchestrator', value: { ...DEFAULT_ORCHESTRATOR, maxParallel: 6 } }, { orchestrator: orch });
    expect(roster.ok).toBe(false);
    for (const key of ['cliPaths', 'aiMemory', 'remoteAccess', 'theme']) expect(remoteAllowed('celular', IPC.settingsSet, { key, value: null }, { orchestrator: orch }).ok, key).toBe(false);
  });

  it('computador: tudo, menos instalar, abrir coisas na outra tela, diálogos de arquivo e o próprio acesso remoto', () => {
    for (const ch of IPC_CHANNELS) expect(remoteAllowed('computador', ch, undefined, { orchestrator: orch }).ok, ch).toBe(!COMPUTER_BLOCKED.has(ch));
    for (const ch of IPC_CHANNELS.filter((c) => c.startsWith('remote:'))) expect(COMPUTER_BLOCKED.has(ch), ch).toBe(true);
    expect(COMPUTER_BLOCKED.has(IPC.installerInstall)).toBe(true);
    expect(COMPUTER_BLOCKED.has(IPC.terminalWrite)).toBe(false);
    for (const key of ['remoteAccess', 'aiMemory', 'cliPaths']) expect(remoteAllowed('computador', IPC.settingsSet, { key, value: null }, { orchestrator: orch }).ok, key).toBe(false);
    expect(remoteAllowed('computador', IPC.settingsSet, { key: 'orchestrator', value: { ...DEFAULT_ORCHESTRATOR, lead: 'codex' } }, { orchestrator: orch }).ok).toBe(true);
  });
});

describe('página do celular', () => {
  it('monta tudo com textContent: nada de innerHTML, eval ou HTML vindo dos dados', () => {
    const js = readFileSync(join(__dirname, '../../src/main/remote/web/app.js'), 'utf8');
    for (const bad of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(', 'new Function']) expect(js, bad).not.toContain(bad);
    const html = readFileSync(join(__dirname, '../../src/main/remote/web/index.html'), 'utf8');
    expect(html).not.toMatch(/<script>[^<]/); // sem script inline (CSP script-src 'self')
    expect(html).not.toMatch(/ on[a-z]+=/i);
  });
});

describe('aparelhos e pareamento', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'devfusion-remote-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('o token só é aceito inteiro; o arquivo guarda o hash, nunca o segredo (R4)', () => {
    const store = new DeviceStore(join(dir, 'devices.json'));
    const { device, token } = store.issue('iPhone <script>', 'celular');
    expect(device.name).toBe('iPhone script');
    expect(store.verify(token)?.id).toBe(device.id);
    expect(store.verify(`${token.slice(0, -1)}x`)).toBeNull();
    expect(store.verify(`${device.id}.`)).toBeNull();
    expect(store.verify(null)).toBeNull();
    const file = readFileSync(join(dir, 'devices.json'), 'utf8');
    expect(file).not.toContain(token.split('.')[1]);
    expect(new DeviceStore(join(dir, 'devices.json')).verify(token)?.profile).toBe('celular');
    expect(store.revoke(device.id)).toBe(true);
    expect(store.verify(token)).toBeNull();
  });

  it('código de uso único, expira em 2 minutos e trava após 5 erros', () => {
    let t = 1_000_000;
    const p = new PairingManager(() => t);
    const { code } = p.start('celular');
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);
    expect(p.attempt((c) => c === code, 'computador')).toEqual({ ok: false, reason: 'wrong' });
    expect(p.attempt((c) => c === code, 'celular')).toEqual({ ok: true, profile: 'celular' });
    expect(p.attempt((c) => c === code, 'celular')).toEqual({ ok: false, reason: 'expired' });
    const second = p.start('celular').code;
    t += PAIR_TTL_MS + 1;
    expect(p.attempt((c) => c === second, 'celular')).toEqual({ ok: false, reason: 'expired' });
    const third = p.start('celular').code;
    for (let i = 0; i < PAIR_MAX_FAILURES; i++) p.attempt(() => false, 'celular');
    expect(p.attempt((c) => c === third, 'celular')).toEqual({ ok: false, reason: 'locked' });
    t += PAIR_LOCK_MS + 1;
    const fourth = p.start('celular').code;
    expect(p.attempt((c) => c === fourth, 'celular').ok).toBe(true);
  });

  it('a prova do pareamento depende do certificado visto (intermediário com outro certificado falha)', () => {
    expect(pairProof('ABCD2345', 'AA:BB')).toBe(pairProof('abcd2345', 'aa:bb'));
    expect(pairProof('ABCD2345', 'AA:BB')).not.toBe(pairProof('ABCD2345', 'AA:BC'));
  });

  it('cookie', () => {
    expect(readCookie('a=1; dfr=abc.def; b=2', 'dfr')).toBe('abc.def');
    expect(readCookie(undefined, 'dfr')).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Integração: servidor HTTPS/WSS real em 127.0.0.1.

function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = netServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
}

function https(port: number, method: string, path: string, opts: { body?: unknown; cookie?: string; origin?: boolean } = {}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; json: unknown; text: string }> {
  return new Promise((resolve, reject) => {
    const body = opts.body === undefined ? undefined : JSON.stringify(opts.body);
    const headers: Record<string, string> = {};
    if (body) { headers['Content-Type'] = 'application/json'; headers['X-DevFusion'] = '1'; }
    if (opts.origin !== false) headers['Origin'] = `https://127.0.0.1:${port}`;
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    const req = request({ host: '127.0.0.1', port, path, method, rejectUnauthorized: false, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => { let json: unknown = null; try { json = JSON.parse(text); } catch { /* texto */ } resolve({ status: res.statusCode ?? 0, headers: res.headers, json, text }); });
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('servidor do acesso remoto (HTTPS/WSS reais em localhost)', () => {
  let dir: string;
  let port: number;
  let settings: RemoteAccessSettings;
  let server: RemoteServer;
  let calls: Array<{ channel: string; arg: unknown; caller: string | undefined }>;
  let audits: string[];
  let confirmAnswer: boolean | null;

  const dispatch = async (channel: IpcChannel, arg: unknown): Promise<IpcResult<unknown>> => {
    calls.push({ channel, arg, caller: remoteCaller.getStore()?.name });
    if (channel === IPC.worktreesMerge) {
      const c = remoteCaller.getStore()!;
      confirmAnswer = await c.confirm('Integrar worktree', 'Integrar?', ['detalhe'], 'Integrar');
      return { ok: true, data: confirmAnswer };
    }
    return { ok: true, data: { channel } };
  };

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'devfusion-remote-srv-'));
    port = await freePort();
    settings = { ...DEFAULT_REMOTE_ACCESS, enabled: true, port, deviceName: 'Mac de teste' };
    calls = []; audits = []; confirmAnswer = null;
    server = new RemoteServer({
      dir, settings: () => settings, dispatch, currentOrchestrator: () => orch,
      phoneState: async () => ({ machine: 'Mac de teste' } as unknown as PhoneState),
      phoneEvent: (e) => (e === IPC_EVENTS.workers ? { event: 'changed', payload: {} } : null),
      audit: (a) => audits.push(a), onChange: () => undefined, log,
      web: { html: '<!doctype html><title>x</title>', js: '1', css: 'a{}' }, qr: async () => null,
      bindAddresses: () => ['127.0.0.1', '8.8.8.8'],
    });
    await server.sync();
  }, 30_000);

  afterEach(async () => { await server.stop(); rmSync(dir, { recursive: true, force: true }); });

  it('desligado: nenhuma porta aberta (R1); endereço público nunca entra na lista', async () => {
    expect(server.listening()).toEqual(['127.0.0.1']);
    settings = { ...settings, enabled: false };
    await server.sync();
    expect(server.listening()).toEqual([]);
    await expect(https(port, 'GET', '/')).rejects.toThrow();
  });

  it('página do celular com cabeçalhos de segurança; API exige pareamento', async () => {
    const page = await https(port, 'GET', '/');
    expect(page.status).toBe(200);
    expect(String(page.headers['content-security-policy'])).toContain("default-src 'none'");
    expect(page.headers['x-frame-options']).toBe('DENY');
    expect((await https(port, 'GET', '/api/state')).status).toBe(401);
    expect((await https(port, 'GET', '/api/state', { cookie: 'dfr=0123456789abcdef.xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx' })).status).toBe(401);
  });

  it('celular: pareia, vê o estado, chama só o permitido e cai ao ser revogado (R4, R5, R7)', async () => {
    expect((await https(port, 'POST', '/api/pair', { body: { code: 'AAAAAAAA', name: 'iPhone' } })).status).toBe(403);
    const { code } = server.pairing.start('celular');
    // Sem Origin da própria página: recusado (proteção contra outro site no navegador do celular).
    expect((await https(port, 'POST', '/api/pair', { body: { code }, origin: false })).status).toBe(403);
    const paired = await https(port, 'POST', '/api/pair', { body: { code, name: 'iPhone' } });
    expect(paired.status).toBe(200);
    const setCookie = String(paired.headers['set-cookie']);
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/Secure/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    const cookie = setCookie.split(';')[0]!;
    // Código já usado.
    expect((await https(port, 'POST', '/api/pair', { body: { code } })).status).toBe(403);

    expect((await https(port, 'GET', '/api/state', { cookie })).json).toEqual({ machine: 'Mac de teste' });
    const stop = await https(port, 'POST', '/api/call', { cookie, body: { channel: IPC.agentsStopAll } });
    expect(stop.json).toEqual({ ok: true, data: { channel: IPC.agentsStopAll } });
    expect(calls.at(-1)).toMatchObject({ channel: IPC.agentsStopAll, caller: 'iPhone' });
    const term = await https(port, 'POST', '/api/call', { cookie, body: { channel: IPC.terminalWrite, arg: { agent: 'claude', data: 'rm -rf /\r' } } });
    expect(term.json).toMatchObject({ ok: false, error: { code: 'REMOTE_BLOCKED' } });
    expect(calls.some((c) => c.channel === IPC.terminalWrite)).toBe(false);
    expect(audits).toContain('remote.blocked');

    const device = server.devices.list()[0]!;
    expect(device.profile).toBe('celular');
    server.revoke(device.id);
    expect((await https(port, 'GET', '/api/state', { cookie })).status).toBe(401);
  });

  it('computador: pareia com prova ligada ao certificado, controla, confirma na própria máquina e é derrubado ao revogar (R9, R11, R5)', async () => {
    const clientDir = mkdtempSync(join(tmpdir(), 'devfusion-remote-cli-'));
    const client = new RemoteClient({ file: join(clientDir, 'servers.json'), encrypt: (p) => `enc:${p}`, decrypt: (e) => e.slice(4), myName: () => 'PC de teste', log, onChange: () => undefined });
    try {
      await expect(client.pair('127.0.0.1', port, 'AAAAAAAA')).rejects.toThrow(/expirado|inexistente/);
      const { code } = server.pairing.start('computador');
      const logged: string[] = [];
      const spies = (['log', 'warn', 'error'] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logged.push(a.join(' ')); }));
      const known = await client.pair('127.0.0.1', port, code);
      expect(known).toMatchObject({ name: 'Mac de teste', fingerprint: server.fingerprint() });
      expect(readFileSync(join(clientDir, 'servers.json'), 'utf8')).toContain('enc:');
      // R13: o token não aparece no log, nem do servidor nem do cliente.
      const token = (JSON.parse(readFileSync(join(clientDir, 'servers.json'), 'utf8')) as Array<{ token: string }>)[0]!.token.slice(4);
      expect(token).toMatch(/^[a-f0-9]{16}\.[A-Za-z0-9_-]{43}$/);
      spies.forEach((sp) => sp.mockRestore());
      expect(logged.join('\n')).not.toContain(token.split('.')[1]);
      expect(logged.join('\n')).not.toContain(code);

      const events: string[] = [];
      const questions: string[] = [];
      let lost: string | null = null;
      const session = await client.open(known.id, {
        onEvent: (e) => events.push(e),
        onConfirm: async (q) => { questions.push(q.title); return true; },
        onLost: (r) => { lost = r; },
        onReconnected: () => undefined,
      });
      expect(server.connections()).toMatchObject([{ name: 'PC de teste', profile: 'computador' }]);
      expect(await session.call(IPC.agentsList, undefined)).toEqual({ ok: true, data: { channel: IPC.agentsList } });
      expect(await session.call(IPC.terminalWrite, { agent: 'claude', data: 'ls\r' })).toMatchObject({ ok: true });
      expect(await session.call(IPC.installerInstall, { methodId: 'x' })).toMatchObject({ ok: false, error: { code: 'REMOTE_BLOCKED' } });
      expect(await session.call(IPC.remotePairStart, { profile: 'computador' })).toMatchObject({ ok: false, error: { code: 'REMOTE_BLOCKED' } });
      // Confirmação nativa: perguntada no cliente, não na máquina servidora.
      expect(await session.call(IPC.worktreesMerge, { id: 'x' })).toEqual({ ok: true, data: true });
      expect(questions).toEqual(['Integrar worktree']);
      // Ack do terminal remoto não mexe no controle de fluxo local.
      await session.call(IPC.terminalAck, { agent: 'claude', bytes: 10 });
      expect(calls.some((c) => c.channel === IPC.terminalAck)).toBe(false);

      server.broadcast(IPC_EVENTS.terminalData, { agent: 'claude', data: 'oi' });
      await new Promise((r) => setTimeout(r, 100));
      expect(events).toContain(IPC_EVENTS.terminalData);

      server.revoke(server.devices.list()[0]!.id);
      await new Promise((r) => setTimeout(r, 300));
      expect(server.connections()).toEqual([]);
      expect(lost).toMatch(/revogada/);
      session.close();
      await expect(client.open(known.id, { onEvent: () => undefined, onConfirm: async () => false, onLost: () => undefined, onReconnected: () => undefined })).rejects.toThrow(/revogada/);
    } finally {
      client.closeAll();
      rmSync(clientDir, { recursive: true, force: true });
    }
  }, 30_000);

  it('certificado diferente do fixado: o cliente recusa (R10)', async () => {
    const clientDir = mkdtempSync(join(tmpdir(), 'devfusion-remote-cli-'));
    const client = new RemoteClient({ file: join(clientDir, 'servers.json'), encrypt: (p) => p, decrypt: (e) => e, myName: () => 'PC', log, onChange: () => undefined });
    try {
      const known = await client.pair('127.0.0.1', port, server.pairing.start('computador').code);
      // "Reinstala" a outra máquina: certificado novo na mesma porta.
      await server.stop();
      rmSync(join(dir, 'tls.json'));
      server = new RemoteServer({
        dir, settings: () => settings, dispatch, currentOrchestrator: () => orch, phoneState: async () => ({}) as PhoneState, phoneEvent: () => null,
        audit: () => undefined, onChange: () => undefined, log, web: { html: '', js: '', css: '' }, qr: async () => null, bindAddresses: () => ['127.0.0.1'],
      });
      await server.sync();
      expect(server.fingerprint()).not.toBe(known.fingerprint);
      await expect(client.open(known.id, { onEvent: () => undefined, onConfirm: async () => false, onLost: () => undefined, onReconnected: () => undefined })).rejects.toThrow(/certificado/);
    } finally {
      client.closeAll();
      rmSync(clientDir, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('certificado', () => {
  it('atende as exigências do iOS: SAN, serverAuth e validade ≤ 825 dias', async () => {
    const { X509Certificate } = await import('node:crypto');
    const { ensureTls } = await import('../../src/main/remote/credentials');
    const dir = mkdtempSync(join(tmpdir(), 'devfusion-tls-'));
    try {
      const t = await ensureTls(join(dir, 'tls.json'), 'Mac', ['192.168.15.77']);
      const x = new X509Certificate(t.cert);
      expect(x.subjectAltName).toContain('IP Address:192.168.15.77');
      expect(x.subjectAltName).toContain('DNS:localhost');
      expect(x.keyUsage).toContain('1.3.6.1.5.5.7.3.1'); // serverAuth
      const days = (new Date(x.validTo).getTime() - new Date(x.validFrom).getTime()) / 86_400_000;
      expect(days).toBeLessThanOrEqual(825);
      // Reaproveitado na próxima vez (mesma impressão digital: computadores pareados continuam valendo).
      expect((await ensureTls(join(dir, 'tls.json'), 'Mac', ['10.0.0.2'])).fingerprint).toBe(t.fingerprint);
      expect(readFileSync(join(dir, 'tls.json'), 'utf8')).toContain('PRIVATE KEY');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
