import { z } from 'zod';
import { ORCH_AGENTS, type OrchAgentId } from './agentIds';

/**
 * Dev Orchestrator (Fase 9): um agente oficial (Claude Code, Codex ou Google Antigravity) no papel de
 * gerente de projeto distribui tarefas para workers com modelo e esforço escolhidos pela classe da tarefa.
 * O DevFusion só inicia as CLIs com flags documentadas e mostra os workers.
 */
export const ORCH_TIERS = ['trivial', 'rotina', 'complexa', 'critica'] as const;
export type OrchTier = (typeof ORCH_TIERS)[number];
export const TIER_LABEL: Record<OrchTier, string> = { trivial: 'trivial', rotina: 'rotina', complexa: 'complexa', critica: 'crítica' };
export const TIER_HINT: Record<OrchTier, string> = {
  trivial: 'renomear, ajustar texto, rodar e ler testes, perguntas sobre o código',
  rotina: 'bugfix localizado, teste unitário, revisão de diff pequeno',
  complexa: 'feature em vários arquivos, refatoração, revisão de arquitetura',
  critica: 'segurança, migração de dados, mudança difícil de desfazer (sempre com revisão cruzada)',
};

// Modelos conferidos nesta máquina: `claude --model` aceita o nome completo; os do Codex vêm do
// cache de modelos da CLI (`~/.codex/models_cache.json`, 2026-11-21).
export const CLAUDE_MODELS = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5', 'claude-fable-5-2'] as const;
export const CODEX_MODELS = ['gpt-6-luna', 'gpt-6.1-terra', 'gpt-6.2-sol', 'gpt-6.2-astra'] as const;
/**
 * Antigravity: nomes base da lista de `agy models` (2026-12-14, conta Google AI Pro). O modelo usado é
 * `<base>-<esforço>` (ex.: `gemini-4-neon-high`); `agyModelSlug` ajusta o esforço ao que cada modelo aceita.
 * Claude dentro do Antigravity usa a cota "Claude and GPT models" do Google, separada da cota do Claude Code.
 */
export const AGY_MODELS = ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-neon', 'claude-sonnet-5-5', 'claude-opus-5-5'] as const;
export type AgyModel = (typeof AGY_MODELS)[number];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export const EFFORT_LABEL: Record<Effort, string> = { low: 'baixo', medium: 'médio', high: 'alto', xhigh: 'muito alto', max: 'máximo' };
/** Esforços aceitos por modelo no Antigravity (sufixos listados por `agy models`). */
const AGY_EFFORTS: Record<AgyModel, readonly Effort[]> = {
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'claude-sonnet-5-5': ['low', 'medium', 'high'],
  'claude-opus-5-5': ['low', 'medium', 'high'],
};
/** Esforço que o Antigravity aceita para o modelo: o pedido, ou o mais alto disponível abaixo dele. */
export function agyEffort(model: AgyModel, effort: Effort): Effort {
  const ok = AGY_EFFORTS[model];
  for (let i = EFFORTS.indexOf(effort); i >= 0; i--) if (ok.includes(EFFORTS[i]!)) return EFFORTS[i]!;
  return ok[0]!;
}
/** Nome do modelo para `agy --model` (ex.: `gemini-4-neon-xhigh`). */
export const agyModelSlug = (s: { model: AgyModel; effort: Effort }) => `${s.model}-${agyEffort(s.model, s.effort)}`;
export const MODEL_LABEL: Record<string, string> = {
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen', 'gemini-4-carbon': 'Gemini 4 Carbon', 'gemini-4-neon': 'Gemini 4 Neon',
  'claude-haiku-5-5': 'Haiku 5.5', 'claude-sonnet-5-5': 'Sonnet 5.5', 'claude-opus-5-5': 'Opus 5.5', 'claude-fable-5-2': 'Fable 5.2',
  'gpt-6-luna': 'GPT-6-Luna', 'gpt-6.1-terra': 'GPT-6.1-Terra', 'gpt-6.2-sol': 'GPT-6.2-Sol', 'gpt-6.2-astra': 'GPT-6.2-Astra',
};
export const modelLabel = (m: string | null) => (m ? MODEL_LABEL[m] ?? m : 'modelo do orquestrador');

/** Nível de gasto de tokens, escolhido na barra de modo. "alto" = modelos de Configurações. */
export const SPEND_LEVELS = ['ultra-baixo', 'medio', 'alto', 'muito-alto', 'ultra'] as const;
export type SpendLevel = (typeof SPEND_LEVELS)[number];
export const SPEND_LABEL: Record<SpendLevel, string> = { 'ultra-baixo': 'Ultra baixo', medio: 'Médio', alto: 'Alto', 'muito-alto': 'Muito alto', ultra: 'Ultra' };
export const SPEND_HINT: Record<SpendLevel, string> = {
  'ultra-baixo': 'Modelos leves no que é simples; tarefa difícil ainda usa modelo forte.',
  medio: 'Econômico no dia a dia, com um pouco mais de esforço.',
  alto: 'Usa os modelos definidos em Configurações → Dev Orchestrator.',
  'muito-alto': 'Modelos fortes já nas tarefas de rotina. Gasta bem mais.',
  ultra: 'Esforço máximo no que é difícil. Gasta muito da cota.',
};

const effort = z.enum(EFFORTS);
const claudeSlot = z.object({ model: z.enum(CLAUDE_MODELS), effort }).strict();
const codexSlot = z.object({ model: z.enum(CODEX_MODELS), effort }).strict();
const agySlot = z.object({ model: z.enum(AGY_MODELS), effort }).strict();
type AgySlot = z.infer<typeof agySlot>;
/** Padrões do Antigravity: configurações salvas antes dele continuam válidas. */
const AGY_DEFAULT_LEAD: AgySlot = { model: 'gemini-4-neon', effort: 'high' };
const AGY_DEFAULT_ROSTER: Record<OrchTier, AgySlot> = {
  trivial: { model: 'gemini-4-hydrogen', effort: 'low' },
  rotina: { model: 'gemini-4-hydrogen', effort: 'medium' },
  complexa: { model: 'gemini-4-neon', effort: 'high' },
  critica: { model: 'gemini-4-neon', effort: 'xhigh' },
};
const tierSlot = (t: OrchTier) => z.object({ claude: claudeSlot, codex: codexSlot, antigravity: agySlot.default(AGY_DEFAULT_ROSTER[t]) }).strict();

export const OrchestratorSettingsSchema = z.object({
  /** Layout em três colunas (workers Claude | orquestrador | workers Codex). */
  enabled: z.boolean(),
  /** Qual CLI oficial faz o papel de orquestrador. */
  lead: z.enum(ORCH_AGENTS),
  leadClaude: claudeSlot,
  leadCodex: codexSlot,
  leadAntigravity: agySlot.default(AGY_DEFAULT_LEAD),
  roster: z.object({ trivial: tierSlot('trivial'), rotina: tierSlot('rotina'), complexa: tierSlot('complexa'), critica: tierSlot('critica') }).strict(),
  /** Workers por provedor (Codex, Antigravity) rodando ao mesmo tempo (o script recusa acima disso). */
  maxParallel: z.number().int().min(1).max(6),
  /** `default`: configurações salvas antes deste campo continuam válidas. */
  spend: z.enum(SPEND_LEVELS).default('alto'),
  /** Modo Eco: reduz o gasto por cima de qualquer nível. */
  eco: z.boolean().default(false),
  /** Quatro telas: workers do Claude | orquestrador | workers do Codex | workers do Antigravity. */
  fourColumns: z.boolean().default(false),
}).strict();
export type OrchestratorSettings = z.infer<typeof OrchestratorSettingsSchema>;

export const DEFAULT_ORCHESTRATOR: OrchestratorSettings = {
  enabled: false,
  lead: 'claude',
  leadClaude: { model: 'claude-opus-5-5', effort: 'high' },
  leadCodex: { model: 'gpt-6.2-astra', effort: 'high' },
  leadAntigravity: AGY_DEFAULT_LEAD,
  roster: {
    trivial: { claude: { model: 'claude-sonnet-5-5', effort: 'low' }, codex: { model: 'gpt-6.2-sol', effort: 'low' }, antigravity: AGY_DEFAULT_ROSTER.trivial },
    rotina: { claude: { model: 'claude-sonnet-5-5', effort: 'medium' }, codex: { model: 'gpt-6.2-sol', effort: 'medium' }, antigravity: AGY_DEFAULT_ROSTER.rotina },
    complexa: { claude: { model: 'claude-opus-5-5', effort: 'high' }, codex: { model: 'gpt-6.2-astra', effort: 'high' }, antigravity: AGY_DEFAULT_ROSTER.complexa },
    critica: { claude: { model: 'claude-opus-5-5', effort: 'xhigh' }, codex: { model: 'gpt-6.2-astra', effort: 'xhigh' }, antigravity: AGY_DEFAULT_ROSTER.critica },
  },
  maxParallel: 3,
  spend: 'alto',
  eco: false,
  fourColumns: false,
};

export type WorkerStatus = 'running' | 'completed' | 'failed' | 'stopped';

/** Slot do orquestrador escolhido. */
export const leadSlot = (s: OrchestratorSettings, lead: OrchAgentId): { model: string; effort: Effort } =>
  lead === 'claude' ? s.leadClaude : lead === 'codex' ? s.leadCodex : { model: s.leadAntigravity.model, effort: agyEffort(s.leadAntigravity.model, s.leadAntigravity.effort) };

/** Um worker observado (subagente do Claude, `codex exec` ou `agy -p`). Só fatos lidos dos eventos. */
export interface WorkerInfo {
  id: string;
  provider: OrchAgentId;
  /** Classe da tarefa (null = subagente fora do roster, ex.: Explore). */
  tier: OrchTier | null;
  /** Tipo do subagente ou "codex exec". */
  name: string;
  model: string | null;
  effort: Effort | null;
  task: string;
  status: WorkerStatus;
  /** Última ação observada (ex.: comando executado pelo Codex). */
  activity: string | null;
  /** Resposta final (ou erro), truncada. */
  output: string | null;
  startedAt: string;
  endedAt: string | null;
  tokens: { input: number; output: number } | null;
  /** Pasta onde o worker do Codex rodou (home abreviado). */
  cwd: string | null;
}

export interface WorkersSnapshot {
  /** Orquestrador em execução e qual CLI. */
  lead: OrchAgentId | null;
  workers: WorkerInfo[];
}

export const WorkerStopArgsSchema = z.object({ id: z.string().regex(/^(codex|agy)-\d+-\d+$/) }).strict();
