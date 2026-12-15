import type { OrchAgentId } from '@shared/agentIds';
import type { CatalogModel, ModelSource, ModelStatus, SyncState } from '@shared/models';
import { isEffort, type Effort } from '@shared/orchestrator';
import type { Db } from '../Database';
import type { Discovery } from '../../models/discovery';

const NEW_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const SOURCE_RANK: Record<ModelSource, number> = { observed: 0, docs: 1, cli: 2 };

interface ModelRow {
  provider: OrchAgentId; model_id: string; label: string; efforts_json: string | null; default_effort: string | null; source: ModelSource;
  hidden: number; replacement: string | null; retires_at: string | null; description: string | null; first_seen_at: string; last_seen_at: string; removed_at: string | null;
}
export interface SyncRow {
  provider: OrchAgentId; baseline_at: string | null; last_ok_at: string | null; last_attempt_at: string | null; state: SyncState; message: string | null;
  installed_version: string | null; latest_version: string | null; latest_source: string | null; updated_at: string;
}

/** Resultado de uma sincronização: o que mudou em relação ao catálogo anterior. */
export interface MergeResult { added: string[]; removed: string[]; deprecated: string[] }

/** Catálogo de modelos (tabelas `provider_models` e `provider_sync`, migração 7). */
export class ModelCatalogRepository {
  constructor(private readonly db: Db) {}

  /**
   * Junta uma descoberta ao catálogo. Nada é apagado: modelo que sumiu de uma lista completa fica
   * marcado como removido (o usuário pode tê-lo escolhido). A primeira sincronização vira a referência
   * para "novo", para não marcar o catálogo inteiro como novidade.
   */
  merge(provider: OrchAgentId, d: Discovery, now: Date = new Date()): MergeResult {
    const at = now.toISOString();
    const before = new Map(this.rows(provider).map((r) => [r.model_id, r]));
    const sync = this.sync(provider);
    const result: MergeResult = { added: [], removed: [], deprecated: [] };
    const upsert = this.db.prepare(`INSERT INTO provider_models (provider, model_id, label, efforts_json, default_effort, source, hidden, replacement, retires_at, description, first_seen_at, last_seen_at, removed_at, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(provider, model_id) DO UPDATE SET label = excluded.label, efforts_json = excluded.efforts_json, default_effort = excluded.default_effort,
        source = excluded.source, hidden = excluded.hidden, replacement = excluded.replacement, retires_at = excluded.retires_at,
        description = excluded.description, last_seen_at = excluded.last_seen_at, removed_at = NULL, position = excluded.position`);
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const seen = new Set<string>();
      // Posição: a ordem da fonte (o Codex já ordena por prioridade). Observados vão para o fim.
      const offset = d.source === 'observed' ? 10_000 + before.size : d.source === 'docs' ? 1_000 : 0;
      for (const [i, m] of d.models.entries()) {
        seen.add(m.id);
        const prev = before.get(m.id);
        // Uma fonte mais fraca (ex.: "observado") não rebaixa o que a CLI ou a documentação informaram.
        if (prev && SOURCE_RANK[prev.source] > SOURCE_RANK[d.source] && !prev.removed_at) {
          this.db.prepare('UPDATE provider_models SET last_seen_at = ? WHERE provider = ? AND model_id = ?').run(at, provider, m.id);
          continue;
        }
        if (!prev && sync?.baseline_at) result.added.push(m.id);
        if ((m.replacement || m.retiresAt) && !(prev?.replacement || prev?.retires_at)) result.deprecated.push(m.id);
        upsert.run(provider, m.id, m.label, m.efforts ? JSON.stringify(m.efforts) : null, m.defaultEffort, d.source, m.hidden ? 1 : 0, m.replacement, m.retiresAt, m.description, prev?.first_seen_at ?? at, at, offset + i);
      }
      if (d.complete) {
        for (const r of before.values()) {
          if (r.source !== d.source || seen.has(r.model_id) || r.removed_at) continue;
          this.db.prepare('UPDATE provider_models SET removed_at = ? WHERE provider = ? AND model_id = ?').run(at, provider, r.model_id);
          result.removed.push(r.model_id);
        }
      }
      this.db.exec('COMMIT;');
    } catch (e) {
      this.db.exec('ROLLBACK;');
      throw e;
    }
    return result;
  }

  list(provider: OrchAgentId, now: Date = new Date()): CatalogModel[] {
    const baseline = this.sync(provider)?.baseline_at ?? null;
    return this.rows(provider).map((r) => {
      const efforts = parseEfforts(r.efforts_json);
      let status: ModelStatus = 'active';
      if (r.removed_at) status = 'removed';
      else if (r.replacement || r.retires_at) status = 'deprecated';
      else if (baseline && r.first_seen_at > baseline && now.getTime() - Date.parse(r.first_seen_at) < NEW_FOR_MS) status = 'new';
      return {
        provider, id: r.model_id, label: r.label, efforts, defaultEffort: isEffort(r.default_effort) ? r.default_effort : null, source: r.source,
        hidden: r.hidden === 1, status, replacement: r.replacement, retiresAt: r.retires_at, description: r.description, firstSeenAt: r.first_seen_at, lastSeenAt: r.last_seen_at,
      };
    });
  }

  sync(provider: OrchAgentId): SyncRow | null {
    return (this.db.prepare('SELECT * FROM provider_sync WHERE provider = ?').get(provider) as SyncRow | undefined) ?? null;
  }

  /** Atualiza o estado da sincronização; `ok` também fixa a referência (`baseline_at`) na primeira vez. */
  setSync(provider: OrchAgentId, patch: Partial<Omit<SyncRow, 'provider' | 'updated_at' | 'baseline_at'>>, now: Date = new Date()): SyncRow {
    const at = now.toISOString();
    const cur = this.sync(provider) ?? { provider, baseline_at: null, last_ok_at: null, last_attempt_at: null, state: 'never' as SyncState, message: null, installed_version: null, latest_version: null, latest_source: null, updated_at: at };
    const next: SyncRow = { ...cur, ...patch, provider, updated_at: at };
    if (patch.state === 'ok' && !next.baseline_at) next.baseline_at = next.last_ok_at ?? at;
    this.db.prepare(`INSERT INTO provider_sync (provider, baseline_at, last_ok_at, last_attempt_at, state, message, installed_version, latest_version, latest_source, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider) DO UPDATE SET baseline_at = excluded.baseline_at, last_ok_at = excluded.last_ok_at, last_attempt_at = excluded.last_attempt_at,
        state = excluded.state, message = excluded.message, installed_version = excluded.installed_version, latest_version = excluded.latest_version,
        latest_source = excluded.latest_source, updated_at = excluded.updated_at`)
      .run(provider, next.baseline_at, next.last_ok_at, next.last_attempt_at, next.state, next.message, next.installed_version, next.latest_version, next.latest_source, at);
    return next;
  }

  private rows(provider: OrchAgentId): ModelRow[] {
    return this.db.prepare('SELECT * FROM provider_models WHERE provider = ? ORDER BY position, rowid').all(provider) as unknown as ModelRow[];
  }
}

function parseEfforts(json: string | null): Effort[] | null {
  if (json === null) return null;
  try { const v: unknown = JSON.parse(json); return Array.isArray(v) ? v.filter(isEffort) : null; } catch { return null; }
}
