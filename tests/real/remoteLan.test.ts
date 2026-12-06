/**
 * Teste REAL do acesso remoto na rede local desta máquina (Wi-Fi/cabo), sem 127.0.0.1 de atalho.
 * Só roda com DEVFUSION_REAL_TESTS=1. Não envia nada para fora da rede local.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection } from 'node:net';
import { request } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { IPC } from '../../src/shared/ipcChannels';
import { DEFAULT_REMOTE_ACCESS, type PhoneState } from '../../src/shared/remote';
import { lanAddresses, RemoteServer } from '../../src/main/remote/RemoteServer';
import { RemoteClient } from '../../src/main/remote/RemoteClient';
import { createLogger } from '../../src/main/logging/logger';

const enabled = process.env['DEVFUSION_REAL_TESTS'] === '1';
const log = createLogger('real');
const PORT = 47391;

const reachable = (host: string, port: number) => new Promise<boolean>((resolve) => {
  const s = createConnection({ host, port, timeout: 1500 }, () => { s.destroy(); resolve(true); });
  s.on('error', () => resolve(false)); s.on('timeout', () => { s.destroy(); resolve(false); });
});

describe.skipIf(!enabled)('acesso remoto na rede local real', () => {
  it('escuta só no IP da rede local, pareia celular e computador por ele e recusa o loopback', async () => {
    const lan = lanAddresses();
    console.log('endereços da rede local:', lan);
    expect(lan.length).toBeGreaterThan(0);
    const dir = mkdtempSync(join(tmpdir(), 'devfusion-real-remote-'));
    const server = new RemoteServer({
      dir, settings: () => ({ ...DEFAULT_REMOTE_ACCESS, enabled: true, port: PORT, deviceName: 'Mac (teste real)' }),
      dispatch: async (channel) => ({ ok: true, data: { channel } }),
      currentOrchestrator: () => ({}), phoneState: async () => ({ machine: 'Mac (teste real)' }) as PhoneState, phoneEvent: () => null,
      audit: () => undefined, onChange: () => undefined, log, web: { html: '<!doctype html><title>ok</title>', js: '', css: '' }, qr: async () => null,
    });
    const clientDir = mkdtempSync(join(tmpdir(), 'devfusion-real-remote-cli-'));
    const client = new RemoteClient({ file: join(clientDir, 'servers.json'), encrypt: (p) => p, decrypt: (e) => e, myName: () => 'PC (teste real)', log, onChange: () => undefined });
    try {
      await server.sync();
      expect(server.listening()).toEqual(lan);
      expect(await reachable('127.0.0.1', PORT)).toBe(false);
      const ip = lan[0]!;

      // Celular pela rede local.
      const { code } = server.pairing.start('celular');
      const pair = await new Promise<{ status: number; cookie: string }>((resolve, reject) => {
        const body = JSON.stringify({ code, name: 'celular real' });
        const req = request({ host: ip, port: PORT, path: '/api/pair', method: 'POST', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json', 'X-DevFusion': '1', Origin: `https://${ip}:${PORT}` } }, (res) => {
          res.resume(); res.on('end', () => resolve({ status: res.statusCode ?? 0, cookie: String(res.headers['set-cookie']).split(';')[0]! }));
        });
        req.on('error', reject); req.end(body);
      });
      expect(pair.status).toBe(200);

      // Computador pela rede local, com o certificado fixado.
      const known = await client.pair(ip, PORT, server.pairing.start('computador').code);
      const session = await client.open(known.id, { onEvent: () => undefined, onConfirm: async () => false, onLost: () => undefined, onReconnected: () => undefined });
      expect(await session.call(IPC.agentsList, undefined)).toEqual({ ok: true, data: { channel: IPC.agentsList } });
      console.log('conexões:', JSON.stringify(server.connections()));
      expect(server.connections()[0]?.address).toBe(ip);
      session.close();
    } finally {
      client.closeAll();
      await server.stop();
      rmSync(dir, { recursive: true, force: true });
      rmSync(clientDir, { recursive: true, force: true });
    }
  }, 60_000);
});
