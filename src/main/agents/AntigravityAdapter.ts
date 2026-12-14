import type { CliAgentConfig } from './CliAgentAdapter';

/**
 * Google Antigravity: CLI oficial `agy` (antigravity.google/docs/cli/reference), não modificada.
 * Login pela própria CLI (`agy login`, conta Google); o DevFusion nunca lê o chaveiro do sistema.
 * Comandos usados, todos documentados:
 * - `agy` abre a TUI interativa no diretório atual (o PTY já inicia no workspace ou worktree);
 * - `agy login` faz o login oficial (navegador); `agy login --status` só informa (código 0/1);
 * - `--mode plan` é o modo de planejamento (somente leitura) listado na referência da CLI.
 * Nunca usar `--dangerously-skip-permissions`, `--mode auto` nem `-p` (headless) daqui.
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
    automationNote: 'Uso pelo terminal oficial, com encaminhamento manual. Os termos do Antigravity permitem modo headless e ACP, mas o DevFusion ainda não automatiza este agente: cada envio continua sendo seu Enter.',
  },
};
