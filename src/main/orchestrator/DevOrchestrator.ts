import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { AgentId } from '@shared/agentIds';
import { EFFORT_LABEL, ORCH_TIERS, SPEND_HINT, SPEND_LABEL, TIER_HINT, TIER_LABEL, agyEffort, agyModelSlug, modelLabel, type OrchTier, type OrchestratorSettings } from '@shared/orchestrator';
import { shellQuote } from '../usage/ClaudeStatuslineBridge';

/**
 * Dev Orchestrator (Fase 9). O DevFusion NÃO orquestra: ele inicia a CLI oficial escolhida como
 * orquestrador com flags documentadas e entrega a ela:
 *  - as instruções de gerente de projeto (skill) — `--append-system-prompt` no Claude Code,
 *    `-c developer_instructions=…` no Codex, agente personalizado (`--agent`) no Antigravity;
 *  - o roster de workers do Claude como subagentes oficiais (`--agents`, com `model` e `effort`);
 *  - scripts que disparam workers do Codex (`codex exec --json`) e do Antigravity
 *    (`agy -p --output-format stream-json`), comandos documentados;
 *  - hooks oficiais do Claude Code (`--settings`) que só gravam eventos num arquivo para exibição.
 * Quem decide e dispara é o agente; aprovações continuam no terminal do usuário.
 */
export interface OrchestratorContext {
  /** Já resolvida pelo nível de gasto e pelo Eco (`resolveSpend`). */
  settings: OrchestratorSettings;
  /** Pasta de eventos (hooks do Claude e arquivos dos workers do Codex). */
  eventsDir: string;
  /** Script gerado que dispara um worker do Codex. */
  scriptPath: string;
  /** Pasta para worktrees de workers em paralelo. */
  worktreesDir: string;
  workspacePath: string;
  /** Windows: `sh.exe` do Git for Windows. Nas outras plataformas não é usado. */
  shPath?: string | null;
  /** Enquanto este arquivo existir, o script recusa novos workers do Codex (limite semanal). */
  codexBlockPath?: string;
  /** Limite semanal ligado (pontos da cota); null = desligado. */
  weeklyBudgetPercent?: number | null;
  /** Padrão: plataforma atual (injetável para testes). */
  platform?: NodeJS.Platform;
  /** Caminho validado do Codex (null = workers do Codex indisponíveis). */
  codexPath: string | null;
  /** Script gerado que dispara um worker do Antigravity. */
  agyScriptPath?: string;
  /** Enquanto este arquivo existir, o script recusa novos workers do Antigravity (limite semanal). */
  agyBlockPath?: string;
  /** Caminho validado do `agy` (null/ausente = workers do Antigravity indisponíveis). */
  agyPath?: string | null;
  /** Pasta de agentes globais do Antigravity (padrão `~/.gemini/config/agents`). */
  agyAgentsDir?: string;
  /** Antigravity como orquestrador: pasta dos pedidos de worker (WorkerBroker) e scripts de pedido. */
  requestsDir?: string;
  dispatchShPath?: string;
  dispatchPs1Path?: string;
  /** ai-memory ligado e encontrado: só muda as instruções (workers do Codex rodam direto, sem `ai-memory run`). */
  aiMemoryPath: string | null;
}

const isWin = (p: NodeJS.Platform | undefined) => (p ?? process.platform) === 'win32';
/** Caminho entre aspas para o sh. No Git Bash, barras normais (`C:/…`) funcionam em todo lugar. */
const shPathQuote = (path: string, platform?: NodeJS.Platform) => shellQuote(isWin(platform) ? path.replace(/\\/g, '/') : path);
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

export const claudeWorkerName = (tier: OrchTier) => `claude-${tier}`;

const WORKER_PROMPT = [
  'Você é um worker do DevFusion, acionado pelo orquestrador (gerente de projeto).',
  'Faça somente a tarefa recebida, no diretório indicado por ela.',
  'Não faça commit, push, merge, reset nem qualquer operação destrutiva: isso é decisão do usuário.',
  'Termine com um resumo curto: o que mudou (arquivos), como verificou (comandos e resultado real) e pendências.',
].join(' ');

/** Subagentes oficiais do Claude Code (`--agents`), um por classe de tarefa. */
export function claudeWorkerAgents(s: OrchestratorSettings): Record<string, { description: string; prompt: string; model: string; effort: string }> {
  return Object.fromEntries(ORCH_TIERS.map((t) => {
    const slot = s.roster[t].claude;
    return [claudeWorkerName(t), {
      description: `Worker do DevFusion para tarefas da classe "${TIER_LABEL[t]}" (${TIER_HINT[t]}). ${modelLabel(slot.model)}, esforço ${EFFORT_LABEL[slot.effort]}.`,
      prompt: WORKER_PROMPT,
      model: slot.model,
      effort: slot.effort,
    }];
  }));
}

/** Hooks oficiais do Claude Code: cada evento vira um arquivo JSON (só leitura pelo DevFusion). */
export function claudeEventHooks(eventsDir: string, platform?: NodeJS.Platform): Record<string, unknown> {
  const cmd = `cat > ${shPathQuote(eventsDir, platform)}/c-$(date +%s)-$$.json`;
  const entry = (matcher?: string) => [{ ...(matcher ? { matcher } : {}), hooks: [{ type: 'command', command: cmd }] }];
  return { SubagentStart: entry(), SubagentStop: entry(), PreToolUse: entry('Agent|Task'), PostToolUse: entry('Agent|Task') };
}

interface WorkerSpec {
  /** Prefixo dos arquivos de evento (`codex-…`, `agy-…`). */
  prefix: 'codex' | 'agy';
  name: string;
  binPath: string | null;
  blockPath?: string;
  /** Linhas do `case` por classe (definem `model`, `effort` e o que o comando usar). */
  cases: string;
  /** Prepara variáveis antes de disparar (ex.: o prompt do worker). */
  setup: string;
  /** Comando em segundo plano: grava `$b.jsonl` e `$b.err`. */
  exec: string;
  /** Resposta final impressa para o orquestrador. */
  final: string;
}

function workerScript(ctx: OrchestratorContext, w: WorkerSpec): string {
  const win = isWin(ctx.platform);
  const q = (p: string) => shPathQuote(p, ctx.platform);
  // Windows: `.pid` é o PID do Windows (o app encerra com taskkill) e `.spid` o do Git Bash (contagem no script).
  const livePid = win ? 'spid' : 'pid';
  return `#!/bin/sh
# DevFusion — worker do ${w.name} disparado pelo orquestrador (gerado pelo app a cada sessão; não editar).
# Uso: sh <este script> <trivial|rotina|complexa|critica> <pasta> <tarefa>
set -u
EV=${q(ctx.eventsDir)}
BIN=${q(w.binPath ?? '')}
MAX=${ctx.settings.maxParallel}
if [ $# -lt 3 ]; then echo "uso: sh $0 <trivial|rotina|complexa|critica> <pasta> <tarefa>" >&2; exit 2; fi
${w.blockPath ? `if [ -f ${q(w.blockPath)} ]; then echo "DevFusion: limite semanal do ${w.name} atingido. Não dispare novos workers do ${w.name}; avise o usuário." >&2; exit 4; fi
` : ''}if [ -z "$BIN" ]; then echo "DevFusion: o ${w.name} não foi encontrado pelo System Doctor." >&2; exit 2; fi
tier=$1; dir=$2; shift 2; task=$*
case "$tier" in
${w.cases}
  *) echo "DevFusion: classe inválida '$tier' (use trivial, rotina, complexa ou critica)" >&2; exit 2 ;;
esac
${win ? `# Sem conversão automática de caminhos: uma tarefa como "/login" chega intacta ao worker.
export MSYS_NO_PATHCONV=1
dir=$(cygpath -m "$dir")
` : ''}if [ ! -d "$dir" ]; then echo "DevFusion: a pasta não existe: $dir" >&2; exit 2; fi
mkdir -p "$EV"
n=0
for f in "$EV"/${w.prefix}-*.${livePid}; do
  [ -f "$f" ] || continue
  [ -f "\${f%.${livePid}}.exit" ] && continue
  kill -0 "$(cat "$f")" 2>/dev/null && n=$((n + 1))
done
if [ "$n" -ge "$MAX" ]; then echo "DevFusion: limite de $MAX workers do ${w.name} ao mesmo tempo. Espere um terminar e tente de novo." >&2; exit 3; fi
id="${w.prefix}-$(date +%s)-$$"
b="$EV/$id"
printf '%s %s %s\\n' "$tier" "$model" "$effort" > "$b.meta"
printf '%s' "$task" > "$b.task"
printf '%s' "$dir" > "$b.dir"
${w.setup}# Grupo de processos próprio: Parar tudo encerra o worker e os filhos dele.
set -m
${w.exec}
pid=$!
${win ? `echo "$pid" > "$b.spid"
# Espera o executável nativo assumir o processo antes de anotar o PID do Windows.
i=0
while [ $i -lt 10 ]; do
  case "$(cat "/proc/$pid/exename" 2>/dev/null)" in */sh|*/sh.exe|*/bash|*/bash.exe) sleep 0.2; i=$((i + 1)) ;; *) break ;; esac
done
wpid=$(cat "/proc/$pid/winpid" 2>/dev/null)
[ -n "$wpid" ] && echo "$wpid" > "$b.pid"
trap '[ -n "$wpid" ] && taskkill /PID "$wpid" /T /F > /dev/null 2>&1' INT TERM HUP` : `echo "$pid" > "$b.pid"
trap 'kill -TERM -- -$pid 2>/dev/null || kill -TERM $pid 2>/dev/null' INT TERM HUP`}
wait "$pid"
code=$?
echo "$code" > "$b.exit"
echo "DevFusion · worker $id ($tier, $model, esforço $effort) terminou com código $code."
${w.final}
exit "$code"
`;
}

/** Script sh que dispara um worker do Codex (no Windows, pelo Git Bash). Gerado a cada início do orquestrador. */
export function codexWorkerScript(ctx: OrchestratorContext): string {
  return workerScript(ctx, {
    prefix: 'codex', name: 'Codex', binPath: ctx.codexPath, blockPath: ctx.codexBlockPath,
    cases: ORCH_TIERS.map((t) => `  ${t}) model=${ctx.settings.roster[t].codex.model}; effort=${ctx.settings.roster[t].codex.effort} ;;`).join('\n'),
    // Sem `ai-memory run` aqui: o orquestrador já segura a workstream (um segundo `run` recebe 409).
    // A captura do worker fica com os hooks globais que o `ai-memory setup` instalou no Codex.
    setup: '',
    exec: `"$BIN" exec --json --skip-git-repo-check -m "$model" -c "model_reasoning_effort=$effort" -s workspace-write -C "$dir" -o "$b.last" "$task" > "$b.jsonl" 2> "$b.err" < /dev/null &`,
    final: 'if [ -s "$b.last" ]; then cat "$b.last"; else tail -c 2000 "$b.err"; fi',
  });
}

/**
 * Configuração de sessão do worker do Antigravity (`--settings`, nunca gravada em disco pela CLI):
 * comandos de terminal rodam no sandbox oficial sem pedir aprovação; arquivos fora da pasta continuam bloqueados.
 */
export const AGY_WORKER_SETTINGS = JSON.stringify({ toolPermission: 'proceed-in-sandbox' });

/**
 * Script sh que dispara um worker do Antigravity: `agy -p` (headless oficial) com `--mode accept-edits`
 * (edita só dentro da pasta da tarefa) e `--sandbox` (terminal com restrições). Conferido com a CLI 1.5.30.
 */
export function agyWorkerScript(ctx: OrchestratorContext): string {
  return workerScript(ctx, {
    prefix: 'agy', name: 'Antigravity', binPath: ctx.agyPath ?? null, blockPath: ctx.agyBlockPath,
    cases: ORCH_TIERS.map((t) => {
      const slot = ctx.settings.roster[t].antigravity;
      return `  ${t}) model=${slot.model}; effort=${agyEffort(slot.model, slot.effort)}; slug=${agyModelSlug(slot)} ;;`;
    }).join('\n'),
    // O Antigravity trabalha na pasta onde é iniciado: o script entra na pasta da tarefa.
    setup: `cd "$dir" || exit 2
prompt="$(printf '%s\\n\\nTarefa: %s' ${shellQuote(WORKER_PROMPT)} "$task")"
`,
    exec: `"$BIN" -p "$prompt" --output-format stream-json --model "$slug" --mode accept-edits --sandbox --settings ${shellQuote(AGY_WORKER_SETTINGS)} > "$b.jsonl" 2> "$b.err" < /dev/null &`,
    final: `res=$(grep '"event":"result"' "$b.jsonl" | tail -n 1)
if [ -n "$res" ]; then printf '%s\\n' "$res" | cut -c1-6000; else tail -c 2000 "$b.err"; fi`,
  });
}

/**
 * Script de pedido (POSIX) usado pelo Antigravity como orquestrador: grava o pedido e espera a resposta
 * do DevFusion (WorkerBroker), que roda o script do worker fora do terminal isolado do Antigravity.
 */
export function dispatchShScript(ctx: OrchestratorContext): string {
  return `#!/bin/sh
# DevFusion — pedido de worker do orquestrador Antigravity (gerado pelo app a cada sessão; não editar).
# Uso: sh <este script> <codex|antigravity> <trivial|rotina|complexa|critica> <pasta> <tarefa>
set -u
REQ=${shPathQuote(ctx.requestsDir ?? '', ctx.platform)}
if [ $# -lt 4 ]; then echo "uso: sh $0 <codex|antigravity> <trivial|rotina|complexa|critica> <pasta> <tarefa>" >&2; exit 2; fi
provider=$1; tier=$2; dir=$3; shift 3; task=$*
id="r-$(date +%s)-$$"
b="$REQ/$id"
printf '%s' "$provider" > "$b.provider" && printf '%s' "$tier" > "$b.tier" && printf '%s' "$dir" > "$b.dir" && printf '%s' "$task" > "$b.task" && : > "$b.ready" || { echo "DevFusion: não foi possível gravar o pedido em $REQ." >&2; exit 2; }
echo "DevFusion: pedido $id enviado ($provider, $tier). Esperando o worker terminar."
while [ ! -f "$b.code" ]; do sleep 1; done
cat "$b.out"; echo
exit "$(cat "$b.code")"
`;
}

/** Mesmo script de pedido em PowerShell (Windows: o terminal do Antigravity é o PowerShell e o Git Bash não abre nele). */
export function dispatchPs1Script(ctx: OrchestratorContext): string {
  // BOM: o Windows PowerShell 5.1 lê scripts sem BOM no código de página ANSI (acentos no caminho quebrariam).
  return '\uFEFF' + [
    '# DevFusion - pedido de worker do orquestrador Antigravity (gerado pelo app a cada sessao; nao editar).',
    '# Uso: powershell -NoProfile -ExecutionPolicy Bypass -File <este script> <codex|antigravity> <classe> <pasta> <tarefa>',
    'param(',
    '  [Parameter(Mandatory = $true, Position = 0)][string]$Provider,',
    '  [Parameter(Mandatory = $true, Position = 1)][string]$Tier,',
    '  [Parameter(Mandatory = $true, Position = 2)][string]$Dir,',
    '  [Parameter(Mandatory = $true, Position = 3, ValueFromRemainingArguments = $true)][string[]]$Task',
    ')',
    "$ErrorActionPreference = 'Stop'",
    `$req = ${psQuote(ctx.requestsDir ?? '')}`,
    "$id = 'r-' + [guid]::NewGuid().ToString('N')",
    '$b = Join-Path $req $id',
    '$enc = New-Object System.Text.UTF8Encoding($false)',
    "[IO.File]::WriteAllText(\"$b.provider\", $Provider, $enc)",
    "[IO.File]::WriteAllText(\"$b.tier\", $Tier, $enc)",
    "[IO.File]::WriteAllText(\"$b.dir\", $Dir, $enc)",
    "[IO.File]::WriteAllText(\"$b.task\", ($Task -join ' '), $enc)",
    "[IO.File]::WriteAllText(\"$b.ready\", '', $enc)",
    'Write-Output "DevFusion: pedido $id enviado ($Provider, $Tier). Esperando o worker terminar."',
    'while (-not (Test-Path "$b.code")) { Start-Sleep -Milliseconds 500 }',
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    'Write-Output ([IO.File]::ReadAllText("$b.out", $enc))',
    'exit [int]([IO.File]::ReadAllText("$b.code", $enc).Trim())',
    '',
  ].join('\r\n');
}

/** O orquestrador vê o nível de gasto escolhido; o roster da tabela já está ajustado a ele. */
function spendInstructions(s: OrchestratorSettings, weeklyBudget: number | null): string[] {
  return [
    '## Nível de gasto de tokens',
    `- Nível escolhido pelo usuário: **${SPEND_LABEL[s.spend]}**. ${SPEND_HINT[s.spend]} Modo Eco: **${s.eco ? 'ligado' : 'desligado'}**.`,
    '- O roster acima já está ajustado a esse nível. Escolha o worker pela dificuldade real da tarefa e não troque modelo nem esforço por conta própria.',
    '- Economia nunca rebaixa a classe: tarefa difícil vai como complexa ou crítica mesmo no nível mais baixo ou com o Eco ligado.',
    ...(s.eco ? [
      '- Eco: use o mínimo de workers, mande só o contexto necessário, peça respostas curtas e não repita leitura ou teste já feito. Revisão cruzada só na classe crítica ou se o usuário pedir.',
    ] : []),
    ...(weeklyBudget !== null ? [
      `- Limite semanal: o usuário aceita gastar até ${weeklyBudget}% da cota semanal de cada provedor. O DevFusion encerra o agente ao chegar lá, sem aviso. Entregue em etapas pequenas e deixe o trabalho sempre num estado aproveitável.`,
    ] : []),
  ];
}

/** Instruções de gerente de projeto entregues ao orquestrador. */
export function orchestratorInstructions(ctx: OrchestratorContext, lead: AgentId): string {
  const s = ctx.settings;
  const cell = (m: string, e: keyof typeof EFFORT_LABEL) => `${modelLabel(m)}, ${EFFORT_LABEL[e]}`;
  const rows = ORCH_TIERS.map((t) => {
    const r = s.roster[t];
    const claude = lead === 'claude' ? `subagente \`${claudeWorkerName(t)}\` (${cell(r.claude.model, r.claude.effort)})` : '—';
    const codex = ctx.codexPath ? cell(r.codex.model, r.codex.effort) : '—';
    const agy = ctx.agyPath ? cell(r.antigravity.model, agyEffort(r.antigravity.model, r.antigravity.effort)) : '—';
    return `| ${TIER_LABEL[t]} | ${TIER_HINT[t]} | ${claude} | ${codex} | ${agy} |`;
  }).join('\n');
  const win = isWin(ctx.platform);
  // O Claude Code usa o Git Bash no Windows; Codex e Antigravity usam o PowerShell, que precisa do caminho do sh.
  const viaPs = win && lead !== 'claude' && ctx.shPath;
  // Antigravity no centro: o pedido passa pelo DevFusion (WorkerBroker), porque o terminal dele é isolado.
  const viaBroker = lead === 'antigravity' && Boolean(ctx.requestsDir);
  const cmd = (script: string, provider: 'codex' | 'antigravity') => viaBroker
    ? (win
      ? `powershell -NoProfile -ExecutionPolicy Bypass -File ${psQuote(ctx.dispatchPs1Path ?? '')} ${provider} <classe> '<pasta>' '<tarefa>'`
      : `sh ${shPathQuote(ctx.dispatchShPath ?? '', ctx.platform)} ${provider} <classe> <pasta> '<tarefa>'`)
    : viaPs
      ? `& ${psQuote(ctx.shPath!)} ${psQuote(script.replace(/\\/g, '/'))} <classe> '<pasta>' '<tarefa>'`
      : `sh ${shPathQuote(script, ctx.platform)} <classe> <pasta> '<tarefa>'`;
  const quoting = `Escape aspas simples na tarefa${win ? ' e não use aspas duplas nela; escreva a pasta com barras normais (C:/…) e entre aspas' : ''}.`;
  const howToWait = lead === 'claude'
    ? 'Use `run_in_background` no Bash para tarefas longas e leia o resultado quando terminar.'
    : lead === 'codex'
      ? 'Esse comando precisa rodar fora do sandbox (rede e pasta de eventos do DevFusion): peça a aprovação ao usuário quando a CLI solicitar.'
      : 'O comando só entrega o pedido ao DevFusion, que roda o worker fora do seu terminal, e espera a resposta. O usuário aprova o comando no terminal. Tarefas longas: acompanhe com command_status até terminar.';
  return [
    '# DevFusion — Dev Orchestrator',
    'Você é o orquestrador (gerente de projeto) desta sessão do DevFusion. O usuário conversa com você; você planeja, divide o trabalho, distribui para workers com o modelo e o esforço certos, acompanha, integra os resultados e reporta.',
    '',
    '## Regras',
    '- Classifique cada tarefa antes de delegar. Use o worker mais barato que resolve; suba de classe só se o resultado não for bom o bastante.',
    '- Você pode ler o código e planejar. Implementação, testes e revisões vão para workers.',
    '- Implementação e revisão por provedores diferentes quando possível (revisão cruzada). A classe "crítica" exige revisão cruzada.',
    '- Cada provedor tem a própria cota. Distribua o trabalho entre os provedores disponíveis para não esgotar um só.',
    `- No máximo ${s.maxParallel} workers de cada provedor ao mesmo tempo. Workers que escrevem em paralelo precisam de worktrees separados: \`git worktree add ${shPathQuote(ctx.worktreesDir, ctx.platform)}/<nome> -b devfusion/<nome>\`. Um worker por pasta. Workers de leitura podem compartilhar a pasta.`,
    '- Nunca faça (nem peça a workers) commit na branch principal, push, merge, reset, rebase, apagar branch ou qualquer operação destrutiva sem o usuário pedir. Integrar worktrees é decisão do usuário: mostre o diff e pergunte.',
    '- Antes de iniciar um plano com mais de 3 workers ou com tarefa crítica, apresente o plano e espere o ok do usuário.',
    '- Aprovações de permissão aparecem no terminal; quem responde é o usuário. Não tente contorná-las.',
    '',
    `## Roster (pasta do projeto: ${ctx.workspacePath})`,
    '| Classe | Exemplos | Worker Claude | Worker Codex | Worker Antigravity |',
    '|---|---|---|---|---|',
    rows,
    '',
    ...spendInstructions(s, ctx.weeklyBudgetPercent ?? null),
    '',
    '## Como disparar',
    lead === 'claude'
      ? `- Claude: ferramenta Agent com \`subagent_type\` = \`claude-<classe>\` (ex.: \`${claudeWorkerName('trivial')}\`). Diga na tarefa a pasta onde trabalhar.`
      : `- Workers do Claude não estão disponíveis com o ${lead === 'codex' ? 'Codex' : 'Antigravity'} como orquestrador (decisão de termos do DevFusion). Para usar o Claude, o usuário troca o orquestrador para o Claude Code.`,
    ctx.codexPath
      ? `- Codex: \`${cmd(ctx.scriptPath, 'codex')}\`, com <classe> = trivial | rotina | complexa | critica. A saída final do worker é impressa no fim. ${howToWait} ${quoting}`
      : '- Workers do Codex indisponíveis: o System Doctor não encontrou o Codex.',
    ctx.agyPath && ctx.agyScriptPath
      ? `- Antigravity: \`${cmd(ctx.agyScriptPath, 'antigravity')}\`, mesmas classes. O worker edita só dentro da pasta indicada e roda comandos no sandbox do Antigravity. A última linha é um JSON com \`status\` e \`response\` (resposta final). ${howToWait} ${quoting}`
      : '- Workers do Antigravity indisponíveis: o System Doctor não encontrou o Google Antigravity.',
    '',
    '## Memória',
    ctx.aiMemoryPath
      ? '- O ai-memory está ligado: no começo, procure handoff e decisões do projeto pelas ferramentas do ai-memory; ao fim, registre as decisões duráveis. Workers do Codex rodam direto (o orquestrador já ocupa a workstream do ai-memory); a captura deles vem dos hooks do ai-memory no Codex.'
      : '- Memória compartilhada (ai-memory) desligada nesta sessão.',
    '',
    '## Relatório ao usuário',
    '- Ao concluir, uma tabela: tarefa, worker (provedor, modelo, esforço), resultado verificado, pendências. Sem afirmar o que não foi testado.',
  ].join('\n');
}

/** Grava os scripts dos workers e prepara as pastas. */
export function prepareOrchestrator(ctx: OrchestratorContext): void {
  mkdirSync(ctx.eventsDir, { recursive: true });
  mkdirSync(ctx.worktreesDir, { recursive: true });
  writeFileSync(ctx.scriptPath, codexWorkerScript(ctx), { mode: 0o755 });
  chmodSync(ctx.scriptPath, 0o755);
  if (ctx.agyScriptPath) {
    writeFileSync(ctx.agyScriptPath, agyWorkerScript(ctx), { mode: 0o755 });
    chmodSync(ctx.agyScriptPath, 0o755);
  }
  if (ctx.requestsDir) {
    mkdirSync(ctx.requestsDir, { recursive: true });
    if (ctx.dispatchShPath) { writeFileSync(ctx.dispatchShPath, dispatchShScript(ctx), { mode: 0o755 }); chmodSync(ctx.dispatchShPath, 0o755); }
    if (ctx.dispatchPs1Path) writeFileSync(ctx.dispatchPs1Path, dispatchPs1Script(ctx));
  }
}

/** Argumentos oficiais do Claude Code como orquestrador. `statusLine` é mesclado no mesmo `--settings`. */
export function claudeLeadArgs(ctx: OrchestratorContext, statusLine: Record<string, unknown> | null): string[] {
  const lead = ctx.settings.leadClaude;
  const settings = { ...(statusLine ? { statusLine } : {}), hooks: claudeEventHooks(ctx.eventsDir, ctx.platform) };
  return [
    '--model', lead.model, '--effort', lead.effort,
    '--agents', JSON.stringify(claudeWorkerAgents(ctx.settings)),
    '--append-system-prompt', orchestratorInstructions(ctx, 'claude'),
    '--settings', JSON.stringify(settings),
  ];
}

/** Argumentos oficiais do Codex como orquestrador (`-c` usa valores TOML; string JSON é TOML válido). */
export function codexLeadArgs(ctx: OrchestratorContext): string[] {
  const lead = ctx.settings.leadCodex;
  return ['-m', lead.model, '-c', `model_reasoning_effort=${lead.effort}`, '-c', `developer_instructions=${JSON.stringify(orchestratorInstructions(ctx, 'codex'))}`];
}

/** Nome do agente personalizado do Antigravity gravado pelo DevFusion. */
export const AGY_LEAD_AGENT = 'devfusion-orchestrator';
/**
 * Ferramentas do orquestrador no Antigravity (nomes internos da CLI 1.5.30, conferidos no evento `init`):
 * ler o código, rodar comandos (disparar workers) e perguntar ao usuário. Sem escrita de arquivos.
 */
export const AGY_LEAD_TOOLS = ['view_file', 'list_dir', 'grep_search', 'find_by_name', 'run_command', 'command_status', 'send_command_input', 'ask_question', 'read_url_content', 'search_web'] as const;

/** Arquivo do agente personalizado (formato oficial: Markdown com frontmatter YAML; o corpo é o prompt). */
export function agyLeadAgentFile(ctx: OrchestratorContext): string {
  return [
    '---',
    `name: ${AGY_LEAD_AGENT}`,
    'description: Orquestrador do DevFusion (gerado pelo app a cada sessão; não editar).',
    `tools: [${AGY_LEAD_TOOLS.join(', ')}]`,
    'mainAgent: true',
    'subagent: false',
    '---',
    orchestratorInstructions(ctx, 'antigravity'),
    '',
  ].join('\n');
}

/**
 * Antigravity como orquestrador: a CLI não tem flag de prompt de sistema; o caminho oficial é um agente
 * personalizado (`~/.gemini/config/agents/<nome>.md`) escolhido com `--agent`. O arquivo é reescrito a cada início.
 */
export function agyLeadArgs(ctx: OrchestratorContext): string[] {
  const dir = ctx.agyAgentsDir ?? join(homedir(), '.gemini', 'config', 'agents');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${AGY_LEAD_AGENT}.md`), agyLeadAgentFile(ctx));
  // `--add-dir`: o terminal isolado do Antigravity só grava na pasta do projeto e nas pastas adicionadas.
  return ['--agent', AGY_LEAD_AGENT, '--model', agyModelSlug(ctx.settings.leadAntigravity), ...(ctx.requestsDir ? ['--add-dir', ctx.requestsDir] : [])];
}

/** Argumentos do orquestrador escolhido. */
export function leadArgs(ctx: OrchestratorContext, lead: AgentId, statusLine: Record<string, unknown> | null): string[] {
  return lead === 'claude' ? claudeLeadArgs(ctx, statusLine) : lead === 'codex' ? codexLeadArgs(ctx) : agyLeadArgs(ctx);
}


export const orchestratorPaths = (userData: string) => {
  const base = join(userData, 'orchestrator');
  return {
    eventsDir: join(base, 'events'), scriptPath: join(base, 'devfusion-codex-worker.sh'), agyScriptPath: join(base, 'devfusion-agy-worker.sh'),
    requestsDir: join(base, 'requests'), dispatchShPath: join(base, 'devfusion-dispatch.sh'), dispatchPs1Path: join(base, 'devfusion-dispatch.ps1'),
    worktreesDir: join(base, 'worktrees'), codexBlockPath: join(base, 'codex.blocked'), agyBlockPath: join(base, 'agy.blocked'),
  };
};
