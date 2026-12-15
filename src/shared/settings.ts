import { z } from 'zod';
import { AGENT_IDS } from './agentIds';
import { DEFAULT_WEEKLY_BUDGET, WeeklyBudgetSettingsSchema } from './budget';
import { DEFAULT_ORCHESTRATOR, OrchestratorSettingsSchema } from './orchestrator';
import { DEFAULT_REMOTE_ACCESS, RemoteAccessSettingsSchema } from './remote';

/** Caminho absoluto (POSIX, unidade Windows ou UNC), sem caracteres de controle. */
export const AbsolutePathSchema = z
  .string()
  .min(2)
  .max(1024)
  .refine((p) => !/[\u0000-\u001f]/.test(p), 'Caminho contém caracteres inválidos')
  .refine((p) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\'), 'Use um caminho absoluto');

/**
 * Configurações persistidas no SQLite. Cada chave tem schema e valor padrão;
 * chaves fora deste objeto são rejeitadas. Nunca guardar credenciais aqui.
 */
export const SETTINGS_SCHEMA = {
  theme: z.enum(['dark', 'light', 'system']),
  onboardingCompleted: z.boolean(),
  /** Caminhos de executáveis escolhidos pelo usuário (têm prioridade sobre o PATH). */
  cliPaths: z
    .object({
      git: AbsolutePathSchema.nullable(), claude: AbsolutePathSchema.nullable(), codex: AbsolutePathSchema.nullable(),
      // Opcional na entrada: configurações gravadas antes do Antigravity continuam válidas.
      antigravity: AbsolutePathSchema.nullable().default(null),
    })
    .strict(),
  /** Último workspace aberto (id da tabela workspaces). */
  lastWorkspaceId: z.string().uuid().nullable(),
  /** Rodadas máximas de revisão por tarefa (proteção contra loops). */
  maxReviewRounds: z.number().int().min(1).max(10),
  /** Tamanho da fonte dos terminais e do editor. */
  terminalFontSize: z.number().int().min(10).max(24),
  /** Dias de retenção do histórico do chat (0 = manter sempre). */
  historyRetentionDays: z.number().int().min(0).max(3650),
  /** Notificações do sistema (só com a janela em segundo plano). */
  notifications: z.object({
    agentFailed: z.boolean(), installDone: z.boolean(), usageHigh: z.boolean(),
    /** Modelos novos/descontinuados e fim de atualização de provedor. `default`: configurações antigas continuam válidas. */
    providers: z.boolean().default(true),
  }).strict(),
  /** Consultar o GitHub Releases para avisar de nova versão (nunca baixa nem instala). */
  updateCheck: z.boolean(),
  /** Integração opcional com o ai-memory: iniciar Claude e Codex via `ai-memory run`. */
  aiMemory: z.object({ runAgents: z.boolean() }).strict(),
  /** Dev Orchestrator (Fase 9): orquestrador oficial, roster de workers e limites. */
  orchestrator: OrchestratorSettingsSchema,
  /** Agentes exibidos lado a lado no modo direto (ao menos um). */
  visibleAgents: z.array(z.enum(AGENT_IDS)).min(1).max(AGENT_IDS.length).refine((a) => new Set(a).size === a.length, 'Agente repetido'),
  /** Limite de gasto semanal por provedor. */
  weeklyBudget: WeeklyBudgetSettingsSchema,
  /** Acesso pela rede de casa (Fase 10). Desligado por padrão. */
  remoteAccess: RemoteAccessSettingsSchema,
  /** Provedores de IA: atualização automática das CLIs (desligada por padrão; ligar pede confirmação). */
  providers: z.object({ autoUpdate: z.boolean() }).strict(),
} as const;

export type SettingKey = keyof typeof SETTINGS_SCHEMA;
export type Settings = { [K in SettingKey]: z.infer<(typeof SETTINGS_SCHEMA)[K]> };

export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  onboardingCompleted: false,
  cliPaths: { git: null, claude: null, codex: null, antigravity: null },
  lastWorkspaceId: null,
  maxReviewRounds: 3,
  terminalFontSize: 13,
  historyRetentionDays: 0,
  notifications: { agentFailed: true, installDone: true, usageHigh: true, providers: true },
  updateCheck: true,
  aiMemory: { runAgents: false },
  orchestrator: DEFAULT_ORCHESTRATOR,
  visibleAgents: ['claude', 'codex'],
  weeklyBudget: DEFAULT_WEEKLY_BUDGET,
  remoteAccess: DEFAULT_REMOTE_ACCESS,
  providers: { autoUpdate: false },
};

export const SETTING_KEYS = Object.keys(SETTINGS_SCHEMA) as SettingKey[];

export function isSettingKey(key: unknown): key is SettingKey {
  return typeof key === 'string' && Object.hasOwn(SETTINGS_SCHEMA, key);
}
