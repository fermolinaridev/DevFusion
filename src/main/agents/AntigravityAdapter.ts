import type { CliAgentConfig } from './CliAgentAdapter';

/**
 * Google Antigravity: CLI oficial `agy` (antigravity.google/docs/cli/reference), não modificada.
 * Login pela própria CLI (`agy login`, conta Google); o DevFusion nunca lê o chaveiro do sistema.
 * Comandos usados, todos documentados:
 * - `agy` abre a TUI interativa no diretório atual (o PTY já inicia no workspace ou worktree);
 * - `agy login` faz o login oficial (navegador); `agy login --status` só informa (código 0/1);
 * - `--mode plan` é o modo de planejamento (somente leitura) listado na referência da CLI.
 * No Dev Orchestrator (DevOrchestrator.ts): `--agent` com um agente personalizado como orquestrador e
 * `agy -p` (headless oficial) com `--mode accept-edits --sandbox` nos workers.
 * Nunca usar `--dangerously-skip-permissions` nem `--mode auto`.
 */
export const ANTIGRAVITY_CONFIG: CliAgentConfig = {
  id: 'antigravity',
  name: 'Google Antigravity',
  tool: 'agy',
  agentArgs: [],
  loginArgs: ['login'],
  permissionArgs: { 'cli-default': [], 'read-only': ['--mode', 'plan'] },
  capabilities: {
    interactive: true,
    automatable: false,
    structuredEvents: false,
    automationNote: 'Uso pelo terminal oficial, com encaminhamento manual: cada envio continua sendo seu Enter. No Dev Orchestrator, o Antigravity pode ser o orquestrador ou receber tarefas como worker (modo headless oficial, edição só na pasta da tarefa).',
  },
};
