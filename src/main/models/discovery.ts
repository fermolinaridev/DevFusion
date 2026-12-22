import { z } from 'zod';
import { EFFORTS, MODEL_ID_RE, isEffort, type Effort } from '@shared/orchestrator';
import type { ModelSource } from '@shared/models';

/** Um modelo como a fonte o descreve, antes de virar linha do catálogo. */
export interface DiscoveredModel {
  id: string;
  label: string;
  efforts: Effort[] | null;
  defaultEffort: Effort | null;
  hidden: boolean;
  replacement: string | null;
  retiresAt: string | null;
  description: string | null;
}

export interface Discovery {
  models: DiscoveredModel[];
  source: ModelSource;
  /** A lista é completa (dá para marcar como removido o que sumiu)? Lista parcial ou de fallback, não. */
  complete: boolean;
  note: string | null;
}

export class DiscoveryFormatError extends Error {}

const clip = (s: string | null | undefined, n: number) => (s ? s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : null);

// ------------------------------------------------------------------------------------------------ Codex
/**
 * `codex debug models`: "Render the raw model catalog as JSON" (learn.chatgpt.com/codex/developer-commands).
 * Só os campos usados são validados; o resto é ignorado (o formato tem dezenas de campos internos).
 * Conferido com a CLI 0.177.4 (2026-12-15).
 */
const CodexModelSchema = z.object({
  slug: z.string().regex(MODEL_ID_RE),
  display_name: z.string().max(100).nullish(),
  description: z.string().max(500).nullish(),
  visibility: z.string().max(20).nullish(),
  supported_reasoning_levels: z.array(z.object({ effort: z.string().max(30) }).passthrough()).max(20).nullish(),
  default_reasoning_level: z.string().max(30).nullish(),
  upgrade: z.object({ model: z.string().regex(MODEL_ID_RE), retirement_at: z.string().max(40).nullish() }).passthrough().nullish(),
}).passthrough();
const CodexCatalogSchema = z.object({ models: z.array(z.unknown()).min(1).max(500) }).passthrough();

export function parseCodexModels(stdout: string): DiscoveredModel[] {
  let raw: unknown;
  try { raw = JSON.parse(stdout); } catch { throw new DiscoveryFormatError('Saída de "codex debug models" não é JSON.'); }
  const cat = CodexCatalogSchema.safeParse(raw);
  if (!cat.success) throw new DiscoveryFormatError('Formato inesperado em "codex debug models".');
  const out: DiscoveredModel[] = [];
  for (const item of cat.data.models) {
    const m = CodexModelSchema.safeParse(item);
    if (!m.success) continue;
    const efforts = m.data.supported_reasoning_levels ? m.data.supported_reasoning_levels.map((r) => r.effort).filter(isEffort) : null;
    out.push({
      id: m.data.slug,
      label: clip(m.data.display_name, 80) || m.data.slug,
      efforts: efforts ? sortEfforts(efforts) : null,
      defaultEffort: isEffort(m.data.default_reasoning_level) ? m.data.default_reasoning_level : null,
      hidden: m.data.visibility === 'hide',
      replacement: m.data.upgrade?.model ?? null,
      retiresAt: m.data.upgrade?.retirement_at && !Number.isNaN(Date.parse(m.data.upgrade.retirement_at)) ? new Date(m.data.upgrade.retirement_at).toISOString() : null,
      description: clip(m.data.description, 200),
    });
  }
  if (!out.length) throw new DiscoveryFormatError('Nenhum modelo reconhecido em "codex debug models".');
  return out;
}

// ------------------------------------------------------------------------------------------------ Antigravity
const AGY_SUFFIX = /^(.+)-(none|low|medium|high|xhigh|max)$/;
const AGY_LABEL_SUFFIX = /\s*\((?:none|low|medium|high|xhigh|max)\)\s*$/i;

/**
 * `agy models` ("List available models", antigravity.google/docs/cli/reference): uma linha por modelo,
 * `slug<TAB>nome`. O esforço vem no slug (`gemini-4-neon-high`): agrupamos por nome base. Modelos sem
 * sufixo de esforço (ex.: `gemini-pro-orchestrator`) ficam com lista de esforços vazia.
 * O formato não é documentado em detalhe; conferido com a CLI 1.5.31 (2026-12-15).
 */
export function parseAgyModels(stdout: string): DiscoveredModel[] {
  const byBase = new Map<string, DiscoveredModel>();
  for (const line of stdout.split(/\r?\n/)) {
    const [slugRaw, labelRaw] = line.split('\t');
    const slug = slugRaw?.trim() ?? '';
    if (!labelRaw || !MODEL_ID_RE.test(slug)) continue;
    const m = AGY_SUFFIX.exec(slug);
    const base = m ? m[1]! : slug;
    const effort = m && isEffort(m[2]) ? m[2] : null;
    const label = (clip(labelRaw, 80) ?? slug).replace(AGY_LABEL_SUFFIX, '') || base;
    const cur = byBase.get(base) ?? { id: base, label, efforts: [], defaultEffort: null, hidden: false, replacement: null, retiresAt: null, description: null };
    if (effort && !cur.efforts!.includes(effort)) cur.efforts = sortEfforts([...cur.efforts!, effort]);
    byBase.set(base, cur);
  }
  if (!byBase.size) throw new DiscoveryFormatError('Nenhum modelo reconhecido em "agy models".');
  return [...byBase.values()];
}

// ------------------------------------------------------------------------------------------------ Claude Code
/**
 * O Claude Code não tem comando para listar modelos (conferido no `claude --help` 2.1.346 e em
 * code.claude.com/docs/en/model-config, 2026-12-15). Estratégia documentada:
 *  1. aliases oficiais, que sempre apontam para o modelo mais recente da família (`opus`, `sonnet`, ...);
 *  2. IDs completos da geração atual listados na mesma página;
 *  3. IDs observados na statusline oficial durante as suas sessões (`model.id`).
 * Revisar esta lista quando a página mudar (é a única parte que depende de manutenção).
 */
export const CLAUDE_DOCS_CHECKED = '2026-12-22';
const CLAUDE_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const CLAUDE_DOC_MODELS: ReadonlyArray<{ id: string; label: string; description: string }> = [
  { id: 'haiku', label: 'Haiku (mais recente)', description: 'Alias oficial: sempre o Haiku mais recente.' },
  { id: 'sonnet', label: 'Sonnet (mais recente)', description: 'Alias oficial: sempre o Sonnet mais recente.' },
  { id: 'opus', label: 'Opus (mais recente)', description: 'Alias oficial: sempre o Opus mais recente.' },
  { id: 'fable', label: 'Fable (mais recente)', description: 'Alias oficial: sempre o Fable mais recente.' },
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5', description: 'ID completo (documentação oficial).' },
  { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', description: 'ID completo (documentação oficial).' },
  { id: 'claude-opus-5-6', label: 'Opus 5.6', description: 'ID completo (documentação oficial).' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5', description: 'ID completo (aceito por claude --model).' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'ID completo (documentação oficial).' },
  { id: 'claude-fable-5-2', label: 'Fable 5.2', description: 'ID completo (documentação oficial).' },
];

export function claudeDocModels(): DiscoveredModel[] {
  return CLAUDE_DOC_MODELS.map((m) => ({ id: m.id, label: m.label, efforts: CLAUDE_EFFORTS, defaultEffort: null, hidden: false, replacement: null, retiresAt: null, description: m.description }));
}

/** ID de modelo do Claude visto na statusline (`model.id`), já normalizado; null se não servir. */
export function observedClaudeModel(id: unknown, label?: unknown): DiscoveredModel | null {
  if (typeof id !== 'string') return null;
  const clean = id.trim().toLowerCase().replace(/\[1m\]$/, '');
  if (!MODEL_ID_RE.test(clean) || !clean.startsWith('claude-')) return null;
  return { id: clean, label: (typeof label === 'string' ? clip(label, 80) : null) || clean, efforts: CLAUDE_EFFORTS, defaultEffort: null, hidden: false, replacement: null, retiresAt: null, description: 'Visto na statusline de uma sessão sua.' };
}

function sortEfforts(e: Effort[]): Effort[] { return [...new Set(e)].sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b)); }

// ------------------------------------------------------------------------------------------------ npm
/** `GET https://registry.npmjs.org/-/package/<pacote>/dist-tags` (API pública do registro npm, sem login). */
export const NPM_PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex' } as const;
const DistTagsSchema = z.object({ latest: z.string().max(60) }).catchall(z.string().max(60));
export function parseDistTags(raw: unknown, tag = 'latest'): string | null {
  const r = DistTagsSchema.safeParse(raw);
  if (!r.success) return null;
  const v = r.data[tag] ?? r.data.latest;
  return /^\d+\.\d+\.\d+$/.test(v) ? v : null;
}
