export const AGENT_IDS = ['claude', 'codex', 'antigravity'] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export const AGENT_NAMES: Record<AgentId, string> = { claude: 'Claude Code', codex: 'Codex', antigravity: 'Google Antigravity' };
/** Nome curto (botões, mensagens compactas). */
export const AGENT_SHORT: Record<AgentId, string> = { claude: 'Claude', codex: 'Codex', antigravity: 'Antigravity' };

/**
 * Agentes que podem ser orquestrador ou worker do Dev Orchestrator (Fase 9). O Antigravity fica de fora:
 * o papel exige instruções e workers que só foram validados com Claude Code e Codex.
 */
export const ORCH_AGENTS = ['claude', 'codex'] as const;
export type OrchAgentId = (typeof ORCH_AGENTS)[number];

/**
 * Provedores com leitura estruturada e documentada do uso do plano (base do limite semanal).
 * O Antigravity tem `agy usage --json`, mas os campos não são documentados: fica fora até haver formato oficial.
 */
export const QUOTA_PROVIDERS = ['claude', 'codex'] as const;
export type QuotaProviderId = (typeof QUOTA_PROVIDERS)[number];

export function isAgentId(v: unknown): v is AgentId {
  return typeof v === 'string' && (AGENT_IDS as readonly string[]).includes(v);
}
