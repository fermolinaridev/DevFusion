import { z } from 'zod';
import { ORCH_AGENTS, type OrchAgentId } from './agentIds';
import { AGY_MODELS, CLAUDE_MODELS, CODEX_MODELS, ORCH_TIERS, TIER_LABEL, type Effort, type OrchestratorSettings } from './orchestrator';

/**
 * Catálogo de modelos e estado dos provedores (Claude Code, Codex, Google Antigravity).
 * Fontes, por provedor (detalhes em docs/23-MODELOS-PROVEDORES.md):
 *  - Codex: `codex debug models` (catálogo oficial da CLI, JSON);
 *  - Antigravity: `agy models` (lista da conta, texto `slug<TAB>nome`);
 *  - Claude Code: a CLI não lista modelos. Aliases e IDs da documentação oficial + IDs observados na statusline.
 * O catálogo fica no SQLite; sem rede, vale o último catálogo válido.
 */
export type ModelSource = 'cli' | 'docs' | 'observed';
export const SOURCE_LABEL: Record<ModelSource, string> = { cli: 'CLI oficial', docs: 'documentação oficial', observed: 'visto nas suas sessões' };

/** `new`: apareceu depois da primeira sincronização (últimos 7 dias). `removed`: sumiu da lista oficial. */
export type ModelStatus = 'active' | 'new' | 'deprecated' | 'removed';

export interface CatalogModel {
  provider: OrchAgentId;
  id: string;
  label: string;
  /** Esforços aceitos (null = a fonte não informa; [] = modelo sem variantes de esforço). */
  efforts: Effort[] | null;
  defaultEffort: Effort | null;
  source: ModelSource;
  /** Fora do seletor (ex.: `visibility: hide` no Codex), mantido para avisos e substitutos. */
  hidden: boolean;
  status: ModelStatus;
  /** Substituto indicado pela própria CLI (ex.: `upgrade.model` do Codex). Nunca aplicado sem o usuário. */
  replacement: string | null;
  retiresAt: string | null;
  description: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export type SyncState = 'never' | 'syncing' | 'ok' | 'offline' | 'error' | 'unavailable';
export type UpdateRunState = 'idle' | 'checking' | 'pending' | 'awaiting-consent' | 'running' | 'succeeded' | 'failed' | 'declined';

export interface ProviderState {
  provider: OrchAgentId;
  installed: boolean;
  installedVersion: string | null;
  /** Última versão publicada (registro npm do pacote oficial); null = não há fonte documentada. */
  latestVersion: string | null;
  latestSource: string | null;
  updateAvailable: boolean;
  /** Estado do login (System Doctor). */
  auth: 'ok' | 'missing' | 'unknown';
  sync: { state: SyncState; at: string | null; lastOkAt: string | null; message: string | null; source: string };
  update: { state: UpdateRunState; message: string | null; command: string | null; at: string | null };
  models: CatalogModel[];
}

export interface ModelsSnapshot {
  providers: Record<OrchAgentId, ProviderState>;
  autoUpdate: boolean;
  /** Modelos escolhidos em Configurações que sumiram, foram descontinuados ou não estão no catálogo. */
  warnings: ModelWarning[];
}

export interface ModelWarning {
  provider: OrchAgentId;
  /** Onde está o modelo (ex.: "orquestrador", "worker rotina"). */
  where: string;
  /** Caminho no objeto do orquestrador, para o botão "Usar substituto". */
  path: { kind: 'lead' } | { kind: 'tier'; tier: (typeof ORCH_TIERS)[number] };
  model: string;
  kind: 'removed' | 'deprecated' | 'unknown';
  replacement: string | null;
  retiresAt: string | null;
}

export const ProviderArgsSchema = z.object({ provider: z.enum(ORCH_AGENTS) }).strict();
export const ModelsSyncArgsSchema = z.union([z.undefined(), ProviderArgsSchema]);

/** Ordem de exibição: CLI primeiro na ordem dela; depois o resto pelo nome. */
export function selectableModels(snapshot: ModelsSnapshot | null, provider: OrchAgentId, current?: string): Array<{ id: string; label: string; note: string | null }> {
  const seed = provider === 'claude' ? CLAUDE_MODELS : provider === 'codex' ? CODEX_MODELS : AGY_MODELS;
  const list = snapshot?.providers[provider].models.filter((m) => !m.hidden && m.status !== 'removed') ?? [];
  const out = list.length
    ? list.map((m) => ({ id: m.id, label: m.label, note: m.status === 'new' ? 'novo' : m.status === 'deprecated' ? 'descontinuado' : null }))
    : seed.map((id) => ({ id, label: id, note: null }));
  if (current && !out.some((m) => m.id === current)) out.push({ id: current, label: current, note: 'não listado' });
  return out;
}

/** Confere os modelos escolhidos contra o catálogo. Só avisa: trocar é sempre decisão do usuário. */
export function modelWarnings(o: OrchestratorSettings, providers: Record<OrchAgentId, ProviderState>): ModelWarning[] {
  const out: ModelWarning[] = [];
  const check = (provider: OrchAgentId, model: string, where: string, path: ModelWarning['path']) => {
    const p = providers[provider];
    // Sem catálogo válido (nunca sincronizado ou CLI ausente) não há base para avisar.
    if (!p.sync.lastOkAt || p.models.length === 0) return;
    const m = p.models.find((x) => x.id === model);
    if (!m) { out.push({ provider, where, path, model, kind: 'unknown', replacement: null, retiresAt: null }); return; }
    if (m.status === 'removed' || m.status === 'deprecated') out.push({ provider, where, path, model, kind: m.status, replacement: m.replacement, retiresAt: m.retiresAt });
  };
  check('claude', o.leadClaude.model, 'orquestrador', { kind: 'lead' });
  check('codex', o.leadCodex.model, 'orquestrador', { kind: 'lead' });
  check('antigravity', o.leadAntigravity.model, 'orquestrador', { kind: 'lead' });
  for (const t of ORCH_TIERS) {
    check('claude', o.roster[t].claude.model, `worker ${TIER_LABEL[t]}`, { kind: 'tier', tier: t });
    check('codex', o.roster[t].codex.model, `worker ${TIER_LABEL[t]}`, { kind: 'tier', tier: t });
    check('antigravity', o.roster[t].antigravity.model, `worker ${TIER_LABEL[t]}`, { kind: 'tier', tier: t });
  }
  return out;
}

/** Aplica um substituto num lugar do orquestrador (ação explícita do usuário). */
export function applyReplacement(o: OrchestratorSettings, w: Pick<ModelWarning, 'provider' | 'path'>, model: string): OrchestratorSettings {
  const key = w.provider === 'claude' ? 'leadClaude' : w.provider === 'codex' ? 'leadCodex' : 'leadAntigravity';
  if (w.path.kind === 'lead') return { ...o, [key]: { ...o[key], model } };
  const tier = w.path.tier;
  return { ...o, roster: { ...o.roster, [tier]: { ...o.roster[tier], [w.provider]: { ...o.roster[tier][w.provider], model } } } };
}

/** Maior versão "X.Y.Z" (pré-release ignorada na comparação). */
export function isNewerVersion(latest: string, installed: string): boolean {
  const p = (v: string) => (/(\d+)\.(\d+)\.(\d+)/.exec(v) ?? []).slice(1).map(Number);
  const a = p(latest); const b = p(installed);
  if (a.length < 3 || b.length < 3) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}
