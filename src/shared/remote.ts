import { z } from 'zod';
import { IPC, type IpcChannel } from './ipcChannels';

/**
 * Acesso pela rede de casa (Fase 10). O DevFusion de uma máquina atende o celular (só ver e controlar o
 * limite) e outros computadores pareados (controle total). Nada sai da rede local.
 */
export const REMOTE_PROFILES = ['celular', 'computador'] as const;
export type RemoteProfile = (typeof REMOTE_PROFILES)[number];
export const PROFILE_LABEL: Record<RemoteProfile, string> = { celular: 'Celular', computador: 'Computador' };

export const DEFAULT_REMOTE_PORT = 47321;

export const RemoteAccessSettingsSchema = z.object({
  /** Servidor ligado (desligado por padrão; ligar pede confirmação nativa). */
  enabled: z.boolean(),
  port: z.number().int().min(1024).max(65535),
  /** Nome desta máquina mostrado nos outros aparelhos. */
  deviceName: z.string().trim().min(1).max(40).regex(/^[^\u0000-\u001f<>]+$/),
  /** Impedir o computador de dormir enquanto houver agentes rodando (só com o acesso ligado). */
  keepAwake: z.boolean(),
}).strict();
export type RemoteAccessSettings = z.infer<typeof RemoteAccessSettingsSchema>;
export const DEFAULT_REMOTE_ACCESS: RemoteAccessSettings = { enabled: false, port: DEFAULT_REMOTE_PORT, deviceName: 'DevFusion', keepAwake: false };

/** Aparelho pareado com esta máquina (o token em si nunca é guardado, só o hash). */
export interface PairedDevice {
  id: string;
  name: string;
  profile: RemoteProfile;
  createdAt: string;
  lastSeenAt: string | null;
}

/** Conexão aberta agora com esta máquina. */
export interface RemoteConnection {
  deviceId: string;
  name: string;
  profile: RemoteProfile;
  address: string;
  since: string;
}

export interface PairingOffer {
  profile: RemoteProfile;
  /** Código de uso único (8 caracteres). */
  code: string;
  expiresAt: string;
  /** Endereços para digitar no outro computador ou abrir no celular. */
  urls: string[];
  /** QR code (PNG em data URL) com a URL de pareamento do celular. */
  qrDataUrl: string | null;
}

/** Outra máquina que este DevFusion sabe controlar (cliente). */
export interface KnownServer {
  id: string;
  name: string;
  address: string;
  port: number;
  /** Impressão digital SHA-256 do certificado, fixada no pareamento. */
  fingerprint: string;
  pairedAt: string;
  connected: boolean;
}

export interface RemoteStatus {
  enabled: boolean;
  /** Endereços em que o servidor está escutando agora. */
  listening: string[];
  port: number;
  deviceName: string;
  fingerprint: string | null;
  error: string | null;
  devices: PairedDevice[];
  connections: RemoteConnection[];
  pairing: PairingOffer | null;
  servers: KnownServer[];
}

export const RemotePairStartArgsSchema = z.object({ profile: z.enum(REMOTE_PROFILES) }).strict();
export const RemoteDeviceArgsSchema = z.object({ id: z.string().regex(/^[a-f0-9]{16}$/) }).strict();
export const RemoteServerArgsSchema = z.object({ id: z.string().regex(/^[a-f0-9]{16}$/) }).strict();
export const PAIR_CODE_RE = /^[A-HJ-NP-Z2-9]{8}$/;
export const RemoteConnectArgsSchema = z.object({
  /** IPv4 privado (ou nome .local) da outra máquina. */
  address: z.string().trim().min(3).max(255).regex(/^[A-Za-z0-9.:-]+$/),
  port: z.number().int().min(1024).max(65535),
  code: z.string().trim().toUpperCase().regex(PAIR_CODE_RE, 'Código inválido: 8 letras ou números'),
}).strict();

// ---------------------------------------------------------------------------------------------
// Rede: só faixas privadas.

/** IPv4 em faixa privada (RFC 1918), loopback ou link-local. IPv6: loopback, ULA (fd00::/8) e link-local. */
export function isPrivateAddress(raw: string): boolean {
  let a = raw.trim().toLowerCase();
  if (a.startsWith('::ffff:')) a = a.slice(7); // IPv4 mapeado em IPv6
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(a);
  if (m) {
    const o = m.slice(1).map(Number);
    if (o.some((n) => n > 255)) return false;
    const [x, y] = o as [number, number, number, number];
    return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254);
  }
  if (!a.includes(':')) return false;
  const addr = a.split('%')[0]!;
  return addr === '::1' || /^f[cd][0-9a-f]{2}:/.test(addr) || /^fe[89ab][0-9a-f]:/.test(addr);
}

// ---------------------------------------------------------------------------------------------
// Permissões por perfil.

/** O celular só vê o que está acontecendo e controla o limite (pedido do usuário). */
export const PHONE_CHANNELS: ReadonlySet<IpcChannel> = new Set<IpcChannel>([
  IPC.agentsList, IPC.workersList, IPC.tasksList, IPC.usageGet, IPC.usageRefresh, IPC.budgetGet, IPC.budgetRestart,
  IPC.agentsStopAll, IPC.workersStop, IPC.settingsSet,
]);

/**
 * Computador pareado: tudo, menos o que só faz sentido (ou só é seguro) sentado na máquina:
 * instalar, abrir coisas na tela da outra máquina, diálogos de arquivo e o próprio acesso remoto.
 */
export const COMPUTER_BLOCKED: ReadonlySet<IpcChannel> = new Set<IpcChannel>([
  IPC.installerInstall, IPC.installerOpenSource, IPC.docsOpen, IPC.logsOpenFolder, IPC.worktreesOpenFolder,
  IPC.diagnosticsExport, IPC.historyExport, IPC.workspaceChoose, IPC.updatesOpenRelease,
  IPC.remoteStatus, IPC.remotePairStart, IPC.remotePairCancel, IPC.remoteRevoke, IPC.remoteDisconnectAll,
  IPC.remoteConnect, IPC.remoteOpen, IPC.remoteForget,
  // Atualizar CLIs instala software: só sentado na máquina, como instalar.
  IPC.providersUpdate, IPC.providersUpdateAll,
]);

/** Configurações que só mudam na própria máquina. */
export const LOCAL_ONLY_SETTINGS: ReadonlySet<string> = new Set(['remoteAccess', 'aiMemory', 'cliPaths', 'providers']);

/** Leitura pura: não entra no registro de auditoria a cada chamada. */
export const READ_ONLY_CHANNELS: ReadonlySet<IpcChannel> = new Set<IpcChannel>([
  IPC.appGetInfo, IPC.settingsGetAll, IPC.doctorGetReport, IPC.installerGetMethods, IPC.installerGetState, IPC.workspaceGet,
  IPC.agentsList, IPC.terminalWrite, IPC.terminalResize, IPC.terminalAck, IPC.terminalReplay, IPC.chatList, IPC.tasksList,
  IPC.usageGet, IPC.gitStatus, IPC.explorerList, IPC.explorerDiff, IPC.worktreesList, IPC.worktreesFiles, IPC.worktreesCheckMerge,
  IPC.editorRead, IPC.historyOverview, IPC.historySearch, IPC.historySessions, IPC.dashboardGet, IPC.updatesGet,
  IPC.workersList, IPC.budgetGet, IPC.modelsGet,
]);

export type RemoteDecision = { ok: true } | { ok: false; reason: string };

/**
 * Decide se um aparelho pareado pode chamar o canal com este argumento. `current` = configurações atuais,
 * usadas para conferir que o celular só mexe no nível de gasto e no modo Eco do orquestrador.
 */
export function remoteAllowed(profile: RemoteProfile, channel: IpcChannel, arg: unknown, current: { orchestrator: Record<string, unknown> }): RemoteDecision {
  const blocked = { ok: false as const, reason: 'Disponível só na própria máquina.' };
  if (profile === 'computador') {
    if (COMPUTER_BLOCKED.has(channel)) return blocked;
    if (channel === IPC.settingsSet && LOCAL_ONLY_SETTINGS.has(String((arg as { key?: unknown } | undefined)?.key))) return blocked;
    return { ok: true };
  }
  if (!PHONE_CHANNELS.has(channel)) return { ok: false, reason: 'O celular só acompanha e controla o limite.' };
  if (channel !== IPC.settingsSet) return { ok: true };
  const { key, value } = (arg ?? {}) as { key?: unknown; value?: unknown };
  if (key === 'weeklyBudget') return { ok: true };
  if (key === 'orchestrator' && value && typeof value === 'object') {
    const next = value as Record<string, unknown>;
    const keys = new Set([...Object.keys(next), ...Object.keys(current.orchestrator)]);
    for (const k of keys) {
      if (k === 'spend' || k === 'eco') continue;
      if (JSON.stringify(next[k]) !== JSON.stringify(current.orchestrator[k])) return { ok: false, reason: 'Pelo celular só dá para mudar o nível de gasto e o modo Eco.' };
    }
    return { ok: true };
  }
  return { ok: false, reason: 'Pelo celular só dá para mudar o limite, o nível de gasto e o modo Eco.' };
}

// ---------------------------------------------------------------------------------------------
// O que o celular recebe (só o necessário, textos passados por `redact`).

export interface PhoneAgent {
  agent: import('./agentIds').AgentId;
  status: string;
  kind: string;
  role: 'direct' | 'orchestrator';
  startedAt: string | null;
}
export interface PhoneWorker {
  id: string;
  provider: import('./agentIds').AgentId;
  tier: string | null;
  name: string;
  model: string | null;
  effort: string | null;
  status: string;
  task: string;
  activity: string | null;
  output: string | null;
  startedAt: string;
  endedAt: string | null;
}
export interface PhoneTask {
  id: string;
  title: string;
  status: string;
  developer: import('./agentIds').AgentId;
  reviewer: import('./agentIds').AgentId;
  rounds: number;
  maxRounds: number;
  updatedAt: string;
}
export interface PhoneState {
  machine: string;
  workspace: string | null;
  agents: PhoneAgent[];
  lead: import('./agentIds').AgentId | null;
  workers: PhoneWorker[];
  tasks: PhoneTask[];
  usage: import('./usage').UsageReport;
  budget: import('./budget').BudgetState;
  weeklyBudget: import('./budget').WeeklyBudgetSettings;
  /** Configuração completa do orquestrador (o celular só altera `spend` e `eco`, conferido no main). */
  orchestrator: import('./orchestrator').OrchestratorSettings;
}
