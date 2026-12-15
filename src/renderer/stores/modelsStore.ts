import { create } from 'zustand';
import type { OrchAgentId } from '@shared/agentIds';
import type { ModelsSnapshot } from '@shared/models';
import { registerAgyEfforts, registerModelLabels, type Effort } from '@shared/orchestrator';
import type { IpcResult } from '@shared/ipcContracts';
import { unwrap } from '../lib/ipc';

interface ModelsStoreState {
  snapshot: ModelsSnapshot | null;
  error: string | null;
  init(): () => void;
  sync(provider?: OrchAgentId): Promise<void>;
  update(provider: OrchAgentId): Promise<void>;
  updateAll(): Promise<void>;
}

/** Os nomes e esforços do catálogo valem também para os rótulos e o slug do Antigravity no renderer. */
function publish(s: ModelsSnapshot): ModelsSnapshot {
  const efforts: Record<string, Effort[]> = {};
  const labels: Record<string, string> = {};
  for (const p of Object.values(s.providers)) for (const m of p.models) {
    if (m.label !== m.id) labels[m.id] = m.label;
    if (p.provider === 'antigravity' && m.efforts && m.status !== 'removed') efforts[m.id] = m.efforts;
  }
  registerAgyEfforts(efforts);
  registerModelLabels(labels);
  return s;
}

export const useModelsStore = create<ModelsStoreState>((set) => {
  const run = async (p: Promise<IpcResult<ModelsSnapshot>>) => {
    try { set({ snapshot: publish(await unwrap(p)), error: null }); } catch (e) { set({ error: (e as Error).message }); }
  };
  return {
    snapshot: null,
    error: null,
    init() {
      const off = window.devfusion.models.onChanged((s) => set({ snapshot: publish(s) }));
      void unwrap(window.devfusion.models.get()).then((s) => set((cur) => ({ snapshot: cur.snapshot ?? publish(s) }))).catch(() => undefined);
      return off;
    },
    sync: (provider) => run(window.devfusion.models.sync(provider)),
    update: (provider) => run(window.devfusion.models.update(provider)),
    updateAll: () => run(window.devfusion.models.updateAll()),
  };
});
