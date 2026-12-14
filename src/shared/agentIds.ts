export const AGENT_IDS = ['claude', 'codex', 'antigravity'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export const AGENT_NAMES: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Google Antigravity' };
/** Nome curto (botões, mensagens compactas). */
export const AGENT_SHORT: Record<AgentId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

/**
 * Agentes que podem ser orquestrador ou worker do Dev Orchestrator (Fase 9). O Antigravity entra com
 * os recursos oficiais da CLI `agy` validados nesta máquina: agente personalizado (`--agent`) como
 * orquestrador e modo headless (`agy -p --output-format stream-json`) como worker.
 */
export const ORCH_AGENTS = ['claude', 'codex', 'antigravity'] as const;
export type OrchAgentId = (typeof ORCH_AGENTS)[number];

/**
 * Provedores com leitura estruturada do uso do plano (base do limite semanal).
 * Antigravity: `agy usage --json` (comando oficial; o DevFusion valida o formato e, se mudar, mostra "indisponível").
 */
export const QUOTA_PROVIDERS = ['claude', 'codex', 'antigravity'] as const;
export type QuotaProviderId = (typeof QUOTA_PROVIDERS)[number];

export function isAgentId(v: unknown): v is AgentId {
  return typeof v === 'string' && (AGENT_IDS as readonly string[]).includes(v);
}
