import { AGY_MODELS, CLAUDE_MODELS, CODEX_MODELS, EFFORTS, type Effort, type OrchestratorSettings, type OrchTier, type SpendLevel } from './orchestrator';

/**
 * Nível de gasto e modo Eco do Dev Orchestrator. Só trocam o modelo e o esforço que o orquestrador
 * recebe por classe de tarefa: quem classifica e dispara continua sendo o agente oficial.
 * Nos níveis prontos, "complexa" e "crítica" nunca saem do modelo forte: tarefa difícil usa modelo
 * bom mesmo no nível mais econômico.
 */
type ClaudeSlot = OrchestratorSettings['leadClaude'];
type CodexSlot = OrchestratorSettings['leadCodex'];
type AgySlot = OrchestratorSettings['leadAntigravity'];
type Roster = OrchestratorSettings['roster'];
type Preset = Pick<OrchestratorSettings, 'leadClaude' | 'leadCodex' | 'leadAntigravity' | 'roster'>;

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const OPUS = 'claude-opus-5-5';
const LUNA = 'gpt-6-luna';
const SOL = 'gpt-6.2-sol';
const ASTRA = 'gpt-6.2-astra';
const HYDROGEN = 'gemini-4-hydrogen';
const CARBON = 'gemini-4-carbon';
const NEON = 'gemini-4-neon';
/** `agyEffort`: o Antigravity às vezes precisa de outro esforço para os níveis ficarem em ordem crescente. */
const pair = (claude: ClaudeSlot['model'], codex: CodexSlot['model'], agy: AgySlot['model'], effort: Effort, agyEffort: Effort = effort) =>
  ({ claude: { model: claude, effort }, codex: { model: codex, effort }, antigravity: { model: agy, effort: agyEffort } });
const preset = (lead: ReturnType<typeof pair>, roster: Roster): Preset => ({ leadClaude: lead.claude, leadCodex: lead.codex, leadAntigravity: lead.antigravity, roster });

/** Níveis prontos. "alto" não está aqui: usa o que o usuário define em Configurações. */
const PRESETS: Record<Exclude<SpendLevel, 'alto'>, Preset> = {
  'ultra-baixo': preset(pair(SONNET, SOL, CARBON, 'medium'), {
    trivial: pair(HAIKU, LUNA, HYDROGEN, 'low'), rotina: pair(SONNET, SOL, HYDROGEN, 'low'), complexa: pair(OPUS, ASTRA, NEON, 'medium'), critica: pair(OPUS, ASTRA, NEON, 'high'),
  }),
  medio: preset(pair(SONNET, SOL, CARBON, 'high'), {
    trivial: pair(HAIKU, LUNA, HYDROGEN, 'medium', 'low'), rotina: pair(SONNET, SOL, HYDROGEN, 'medium'), complexa: pair(OPUS, ASTRA, NEON, 'medium'), critica: pair(OPUS, ASTRA, NEON, 'high'),
  }),
  'muito-alto': preset(pair(OPUS, ASTRA, NEON, 'xhigh'), {
    trivial: pair(SONNET, SOL, CARBON, 'medium'), rotina: pair(OPUS, ASTRA, NEON, 'medium'), complexa: pair(OPUS, ASTRA, NEON, 'xhigh'), critica: pair(OPUS, ASTRA, NEON, 'max'),
  }),
  ultra: preset(pair(OPUS, ASTRA, NEON, 'max'), {
    trivial: pair(SONNET, SOL, CARBON, 'high'), rotina: pair(OPUS, ASTRA, NEON, 'high'), complexa: pair(OPUS, ASTRA, NEON, 'max'), critica: pair(OPUS, ASTRA, NEON, 'max'),
  }),
};

/** Workers simultâneos com o Eco ligado. */
export const ECO_MAX_PARALLEL = 2;

/**
 * Posição do slot: modelo primeiro, esforço depois (as listas-semente vão do mais leve ao mais forte).
 * Modelo fora da semente (novo no catálogo) conta como o mais forte: o Eco nunca o mantém por ser "leve".
 */
const rank = (models: readonly string[], s: { model: string; effort: Effort }) => {
  const i = models.indexOf(s.model);
  return (i < 0 ? models.length : i) * EFFORTS.length + EFFORTS.indexOf(s.effort);
};
/** Aliases documentados do Claude Code (sempre o modelo mais recente da família) ficam na posição da família. */
const CLAUDE_ALIAS: Record<string, string> = { haiku: 'claude-haiku-5-5', sonnet: 'claude-sonnet-5-5', opus: 'claude-opus-5-5', best: 'claude-opus-5-5', fable: 'claude-fable-5-2' };
export const claudeRank = (s: ClaudeSlot) => rank(CLAUDE_MODELS, { ...s, model: CLAUDE_ALIAS[s.model] ?? s.model });
export const codexRank = (s: CodexSlot) => rank(CODEX_MODELS, s);
export const agyRank = (s: AgySlot) => rank(AGY_MODELS, s);

/** O mais leve dos dois: o Eco nunca aumenta o que já estava configurado. */
const lighterClaude = (a: ClaudeSlot, b: ClaudeSlot) => (claudeRank(a) <= claudeRank(b) ? a : b);
const lighterCodex = (a: CodexSlot, b: CodexSlot) => (codexRank(a) <= codexRank(b) ? a : b);
const lighterAgy = (a: AgySlot, b: AgySlot) => (agyRank(a) <= agyRank(b) ? a : b);

/** Um degrau a menos de esforço, sem descer abaixo de "médio". */
function stepDown<T extends { effort: Effort }>(s: T): T {
  const i = EFFORTS.indexOf(s.effort);
  return i > EFFORTS.indexOf('medium') ? { ...s, effort: EFFORTS[i - 1]! } : s;
}

function applyEco(p: Preset): Preset {
  const eco = PRESETS['ultra-baixo'].roster;
  const light = (t: OrchTier) => ({
    claude: lighterClaude(p.roster[t].claude, eco[t].claude), codex: lighterCodex(p.roster[t].codex, eco[t].codex), antigravity: lighterAgy(p.roster[t].antigravity, eco[t].antigravity),
  });
  return {
    leadClaude: stepDown(p.leadClaude),
    leadCodex: stepDown(p.leadCodex),
    leadAntigravity: stepDown(p.leadAntigravity),
    roster: {
      trivial: light('trivial'),
      rotina: light('rotina'),
      complexa: { claude: stepDown(p.roster.complexa.claude), codex: stepDown(p.roster.complexa.codex), antigravity: stepDown(p.roster.complexa.antigravity) },
      // Crítica fica intacta: é onde errar custa mais que os tokens economizados.
      critica: p.roster.critica,
    },
  };
}

/**
 * Configuração que vale de fato, depois do nível de gasto e do Eco.
 * Aplicar uma única vez sobre a configuração salva (o Eco não é idempotente).
 */
export function resolveSpend(o: OrchestratorSettings): OrchestratorSettings {
  const base: Preset = o.spend === 'alto' ? { leadClaude: o.leadClaude, leadCodex: o.leadCodex, leadAntigravity: o.leadAntigravity, roster: o.roster } : PRESETS[o.spend];
  const p = o.eco ? applyEco(base) : base;
  return { ...o, ...p, maxParallel: o.eco ? Math.min(o.maxParallel, ECO_MAX_PARALLEL) : o.maxParallel };
}
