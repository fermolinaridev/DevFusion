import { hostname } from 'node:os';
import { join } from 'node:path';
import { IPC_EVENTS, type IpcChannel, type IpcEvent } from '@shared/ipcChannels';
import type { ActionResult, IpcHandlers, IpcResult } from '@shared/ipcContracts';
import type { AgentSessionInfo } from '@shared/agents';
import type { Task } from '@shared/orchestration';
import type { WorkersSnapshot } from '@shared/orchestrator';
import { redact } from '@shared/redact';
import { DEFAULT_REMOTE_ACCESS, type KnownServer, type PhoneState, type RemoteAccessSettings, type RemoteProfile, type RemoteStatus } from '@shared/remote';
import type { Settings } from '@shared/settings';
import type { Logger } from '../logging/logger';
import { cleanName } from './credentials';
import { RemoteClient, type RemoteSession, type SessionHandlers } from './RemoteClient';
import { RemoteServer } from './RemoteServer';
import webCss from './web/app.css?raw';
import webHtml from './web/index.html?raw';
import webJs from './web/app.js?raw';

/** Eventos que fazem o celular buscar o estado de novo (o conteúdo em si nunca vai no evento). */
const PHONE_REFRESH_EVENTS: ReadonlySet<IpcEvent> = new Set([IPC_EVENTS.agentState, IPC_EVENTS.workers, IPC_EVENTS.taskUpdated, IPC_EVENTS.usage, IPC_EVENTS.budget]);
const EVENT_NAMES: ReadonlySet<string> = new Set(Object.values(IPC_EVENTS));

export interface RemoteHubDeps {
  userData: string;
  settings: () => Settings;
  dispatch: (channel: IpcChannel, arg: unknown) => Promise<IpcResult<unknown>>;
  handlers: () => IpcHandlers;
  workspaceName: () => string | null;
  homeDir: string;
  audit: (action: string, target: string | null, metadata: Record<string, unknown>) => void;
  emitStatus: (s: RemoteStatus) => void;
  encrypt: (plain: string) => string;
  decrypt: (enc: string) => string;
  qr: (text: string) => Promise<string | null>;
  bindAddresses?: () => string[];
  log: Logger;
}

/** Nome desta máquina para os outros aparelhos: o configurado ou, no padrão, o nome do computador. */
export function machineName(s: RemoteAccessSettings): string {
  if (s.deviceName !== DEFAULT_REMOTE_ACCESS.deviceName) return s.deviceName;
  return cleanName(hostname().replace(/\.local$/i, '')) || 'DevFusion';
}

/**
 * Junta servidor (esta máquina atendendo outras) e cliente (esta máquina controlando outra).
 */
export class RemoteHub {
  readonly server: RemoteServer;
  readonly client: RemoteClient;

  constructor(private readonly d: RemoteHubDeps) {
    const remote = () => d.settings().remoteAccess;
    this.server = new RemoteServer({
      dir: join(d.userData, 'remote'),
      settings: () => ({ ...remote(), deviceName: machineName(remote()) }),
      dispatch: d.dispatch,
      currentOrchestrator: () => d.settings().orchestrator as unknown as Record<string, unknown>,
      phoneState: () => this.phoneState(),
      phoneEvent: (event) => (PHONE_REFRESH_EVENTS.has(event) ? { event: 'changed', payload: {} } : null),
      audit: d.audit,
      onChange: () => this.changed(),
      log: d.log,
      web: { html: webHtml, js: webJs, css: webCss },
      qr: d.qr,
      ...(d.bindAddresses ? { bindAddresses: d.bindAddresses } : {}),
    });
    this.client = new RemoteClient({
      file: join(d.userData, 'remote', 'servers.json'),
      encrypt: d.encrypt, decrypt: d.decrypt,
      myName: () => machineName(remote()),
      log: d.log,
      onChange: () => this.changed(),
    });
  }

  status(): RemoteStatus {
    const s = this.d.settings().remoteAccess;
    const offer = this.server.pairing.current();
    return {
      enabled: s.enabled,
      listening: this.server.listening(),
      port: s.port,
      deviceName: machineName(s),
      fingerprint: this.server.fingerprint(),
      error: this.server.lastError(),
      devices: this.server.devices.list(),
      connections: this.server.connections(),
      pairing: offer ? { profile: offer.profile, code: offer.code, expiresAt: new Date(offer.expiresAt).toISOString(), urls: this.server.pairingUrls(), qrDataUrl: this.qrCache?.code === offer.code ? this.qrCache.url : null } : null,
      servers: this.client.list(),
    };
  }

  private qrCache: { code: string; url: string | null } | null = null;
  private expiryTimer: NodeJS.Timeout | null = null;

  async pairStart(profile: RemoteProfile): Promise<ActionResult<RemoteStatus>> {
    if (!this.d.settings().remoteAccess.enabled) return { ok: false, reason: 'Ligue o acesso remoto primeiro.' };
    const urls = this.server.pairingUrls();
    if (urls.length === 0) return { ok: false, reason: this.server.lastError() ?? 'O servidor ainda não está escutando na rede local.' };
    const offer = this.server.pairing.start(profile);
    this.qrCache = { code: offer.code, url: profile === 'celular' ? await this.d.qr(`${urls[0]}/pair#c=${offer.code}`) : null };
    this.d.audit('remote.pair-start', null, { profile });
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = setTimeout(() => this.changed(), offer.expiresAt - Date.now() + 50);
    this.expiryTimer.unref();
    this.changed();
    return { ok: true, value: this.status() };
  }

  pairCancel(): RemoteStatus { this.server.pairing.cancel(); this.changed(); return this.status(); }

  broadcast(event: IpcEvent, payload: unknown): void { this.server.broadcast(event, payload); }

  async sync(): Promise<void> {
    try { await this.server.sync(); }
    catch (e) { this.d.log.error('Acesso remoto: falha ao ligar', e); }
    this.changed();
  }

  async connect(address: string, port: number, code: string): Promise<ActionResult<KnownServer>> {
    try { return { ok: true, value: await this.client.pair(address, port, code) }; }
    catch (e) { return { ok: false, reason: (e as Error).message }; }
  }

  openSession(id: string, h: SessionHandlers): Promise<RemoteSession> { return this.client.open(id, h); }

  isEventName(e: string): e is IpcEvent { return EVENT_NAMES.has(e); }

  private changed(): void { this.d.emitStatus(this.status()); }

  async stop(): Promise<void> { this.client.closeAll(); await this.server.stop(); }

  /** O que o celular vê: só o necessário e com os textos passados por `redact`. */
  private async phoneState(): Promise<PhoneState> {
    const h = this.d.handlers();
    const s = this.d.settings();
    const r = (t: string | null) => (t === null ? null : redact(t, this.d.homeDir).slice(0, 600));
    const agents = (await h['agents:list']()) as AgentSessionInfo[];
    const workers = (await h['workers:list']()) as WorkersSnapshot;
    const tasks = (await h['tasks:list']()) as Task[];
    return {
      machine: machineName(s.remoteAccess),
      workspace: this.d.workspaceName(),
      agents: agents.filter((a) => a.kind === 'agent' || a.status === 'running').map((a) => ({ agent: a.agent, status: a.status, kind: a.kind, role: a.role, startedAt: a.startedAt })),
      lead: workers.lead,
      workers: workers.workers.slice(-30).map((w) => ({
        id: w.id, provider: w.provider, tier: w.tier, name: w.name, model: w.model, effort: w.effort, status: w.status,
        task: r(w.task) ?? '', activity: r(w.activity), output: r(w.output), startedAt: w.startedAt, endedAt: w.endedAt,
      })),
      tasks: tasks.slice(0, 30).map((t) => ({ id: t.id, title: r(t.title) ?? '', status: t.status, developer: t.developer, reviewer: t.reviewer, rounds: t.rounds, maxRounds: t.maxRounds, updatedAt: t.updatedAt })),
      usage: await h['usage:get'](),
      budget: await h['budget:get'](),
      weeklyBudget: s.weeklyBudget,
      orchestrator: s.orchestrator,
    };
  }
}
