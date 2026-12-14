import type { AgentId } from '@shared/agentIds';

/**
 * Integração opcional com o ai-memory (github.com/akitaonrails/ai-memory): inicia o agente por
 * `ai-memory run`, que retoma a mesma "workstream" entre Claude Code e Codex.
 * Flags verificadas no código do ai-memory 3.5 (`RunArgs`): as do wrapper vêm antes do nome do
 * agente; o resto é repassado sem alteração ao agente.
 * - `--executable`: usa exatamente o binário que o System Doctor validou;
 * - `--no-exit-prompt`: sem isso, ao fechar o agente o ai-memory mostra um menu e o processo
 *   não termina — o DevFusion depende do fim do processo para encerrar a sessão.
 */
const HARNESS: Partial<Record<AgentId, string>> = { claude: 'claude', codex: 'codex' };

/** O ai-memory só conhece os harnesses do Claude Code e do Codex: os outros agentes iniciam direto. */
export function aiMemorySupports(agent: AgentId): boolean { return HARNESS[agent] !== undefined; }

export function aiMemoryRunCommand(aiMemoryPath: string, agent: AgentId, agentExe: string, nativeArgs: readonly string[]): { file: string; args: string[]; display: string[] } {
  const harness = HARNESS[agent];
  if (!harness) throw new Error(`O ai-memory não tem harness para ${agent}.`);
  return {
    file: aiMemoryPath,
    args: ['run', '--no-exit-prompt', '--executable', agentExe, harness, ...nativeArgs],
    display: ['ai-memory', 'run', harness],
  };
}
