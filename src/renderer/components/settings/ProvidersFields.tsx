import { useState } from 'react';
import { AGENT_NAMES, ORCH_AGENTS, type OrchAgentId } from '@shared/agentIds';
import { SOURCE_LABEL, applyReplacement, type ModelWarning, type ProviderState, type SyncState, type UpdateRunState } from '@shared/models';
import { EFFORT_LABEL, modelLabel } from '@shared/orchestrator';
import { useAppStore } from '../../stores/appStore';
import { useModelsStore } from '../../stores/modelsStore';
import { Button } from '../ui/Modal';

const SYNC_TEXT: Record<SyncState, string> = {
  never: 'ainda não sincronizado', syncing: 'sincronizando…', ok: 'sincronizado', offline: 'sem conexão (último catálogo válido)',
  error: 'falhou (último catálogo válido)', unavailable: 'CLI não encontrada',
};
const UPDATE_TEXT: Record<UpdateRunState, string> = {
  idle: '', checking: 'verificando…', pending: 'aguardando sessões terminarem', 'awaiting-consent': 'aguardando sua confirmação',
  running: 'atualizando…', succeeded: 'atualizado', failed: 'falhou', declined: 'cancelado',
};
const AUTH_TEXT = { ok: 'conectado', missing: 'não conectado', unknown: 'não verificado' } as const;
const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '—');

/** Configurações → Modelos e provedores: versões, login, catálogo de modelos e atualização das CLIs. */
export function ProvidersFields() {
  const snapshot = useModelsStore((s) => s.snapshot);
  const error = useModelsStore((s) => s.error);
  const sync = useModelsStore((s) => s.sync);
  const updateAll = useModelsStore((s) => s.updateAll);
  const autoUpdate = useAppStore((s) => s.settings.providers.autoUpdate);
  const setSetting = useAppStore((s) => s.setSetting);
  const [settingError, setSettingError] = useState<string | null>(null);
  const busy = snapshot ? ORCH_AGENTS.some((p) => ['running', 'awaiting-consent'].includes(snapshot.providers[p].update.state)) : false;
  return (
    <fieldset className="flex flex-col gap-2" data-testid="providers-settings">
      <legend className="mb-1 text-muted">Modelos e provedores</legend>
      <p className="text-xs text-muted">
        Os modelos vêm das CLIs oficiais (<code>codex debug models</code>, <code>agy models</code>). O Claude Code não lista modelos: valem os aliases e IDs da documentação oficial e os modelos vistos nas suas sessões.
        Sincroniza ao abrir o app, a cada 6 horas, depois de atualizar e ao trocar de conta. Sem rede, vale o último catálogo válido. Um modelo novo aparece nos seletores do Dev Orchestrator; o modelo que você escolheu nunca é trocado sozinho.
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button onClick={() => void sync()} disabled={!snapshot} data-testid="models-sync-all">Sincronizar agora</Button>
        <Button onClick={() => void updateAll()} disabled={!snapshot || busy} data-testid="providers-update-all">Atualizar todos…</Button>
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={autoUpdate} data-testid="providers-auto-update" onChange={(e) => void setSetting('providers', { autoUpdate: e.target.checked }).then(setSettingError)} />
        Atualizar automaticamente quando houver versão nova (só com o provedor parado; pede confirmação para ligar)
      </label>
      {settingError && <p role="alert" className="text-xs text-warn">{settingError}</p>}
      {error && <p role="alert" className="text-xs text-warn" data-testid="models-error">{error}</p>}
      {snapshot && snapshot.warnings.length > 0 && <Warnings warnings={snapshot.warnings} />}
      {!snapshot ? <p className="text-xs text-muted">Carregando…</p> : ORCH_AGENTS.map((p) => <ProviderCard key={p} state={snapshot.providers[p]} />)}
    </fieldset>
  );
}

function Warnings({ warnings }: { warnings: ModelWarning[] }) {
  const o = useAppStore((s) => s.settings.orchestrator);
  const setSetting = useAppStore((s) => s.setSetting);
  const KIND = { removed: 'saiu da lista oficial', deprecated: 'descontinuado', unknown: 'não está no catálogo' } as const;
  return (
    <div className="flex flex-col gap-1 rounded border border-warn/50 p-2 text-xs" role="status" data-testid="models-warnings">
      <p className="font-medium">Modelos escolhidos que pedem atenção (nada foi trocado):</p>
      {warnings.map((w) => (
        <div key={`${w.provider}-${w.where}`} className="flex flex-wrap items-center gap-1.5" data-testid="models-warning">
          <span>{AGENT_NAMES[w.provider]} · {w.where}: <span className="font-mono">{w.model}</span> {KIND[w.kind]}{w.retiresAt ? ` (sai em ${new Date(w.retiresAt).toLocaleDateString()})` : ''}.</span>
          {w.replacement && <Button variant="ghost" onClick={() => void setSetting('orchestrator', applyReplacement(o, w, w.replacement!))} data-testid="models-use-replacement">Usar {modelLabel(w.replacement)}</Button>}
        </div>
      ))}
    </div>
  );
}

function ProviderCard({ state: s }: { state: ProviderState }) {
  const sync = useModelsStore((st) => st.sync);
  const update = useModelsStore((st) => st.update);
  const [open, setOpen] = useState(false);
  const visible = s.models.filter((m) => !m.hidden);
  const fresh = visible.filter((m) => m.status === 'new');
  const p: OrchAgentId = s.provider;
  const updating = s.update.state === 'running' || s.update.state === 'awaiting-consent';
  return (
    <div className="flex flex-col gap-1 rounded border border-border p-2 text-xs" data-testid={`provider-${p}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{AGENT_NAMES[p]}</span>
        <span data-testid={`provider-${p}-version`}>versão {s.installedVersion ?? (s.installed ? 'desconhecida' : 'não instalada')}</span>
        <span className="text-muted" data-testid={`provider-${p}-latest`}>
          · publicada: {s.latestVersion ?? (p === 'antigravity' ? 'não informada (a CLI se atualiza sozinha)' : 'indisponível')}
          {s.updateAvailable && <span className="ml-1 rounded bg-accent/20 px-1">nova versão</span>}
        </span>
        <span className="text-muted">· conta: {AUTH_TEXT[s.auth]}</span>
      </div>
      <div className="text-muted" data-testid={`provider-${p}-sync`}>
        Modelos: {SYNC_TEXT[s.sync.state]} · fonte: {s.sync.source} · última sincronização: {when(s.sync.at)}{s.sync.lastOkAt && s.sync.lastOkAt !== s.sync.at ? ` · último catálogo válido: ${when(s.sync.lastOkAt)}` : ''}
        {s.sync.message && <> · {s.sync.message}</>}
      </div>
      <div>
        {visible.length} modelo(s){fresh.length > 0 && <> · <span className="font-medium" data-testid={`provider-${p}-new`}>novos: {fresh.map((m) => m.label).join(', ')}</span></>}
        <button className="ml-2 underline" onClick={() => setOpen(!open)} data-testid={`provider-${p}-toggle`}>{open ? 'esconder' : 'ver lista'}</button>
      </div>
      {open && (
        <ul className="ml-3 list-disc" data-testid={`provider-${p}-models`}>
          {visible.map((m) => (
            <li key={m.id}>
              <span className="font-mono">{m.id}</span> {m.label !== m.id && <>— {m.label}</>}
              {m.efforts && m.efforts.length > 0 && <span className="text-muted"> · esforço: {m.efforts.map((e) => EFFORT_LABEL[e]).join(', ')}</span>}
              <span className="text-muted"> · {SOURCE_LABEL[m.source]}</span>
              {m.status !== 'active' && <span className="ml-1 rounded bg-surface-2 px-1">{m.status === 'new' ? 'novo' : m.status === 'deprecated' ? `descontinuado${m.replacement ? ` → ${m.replacement}` : ''}` : 'fora da lista oficial'}</span>}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button variant="ghost" onClick={() => void sync(p)} disabled={s.sync.state === 'syncing'} data-testid={`provider-${p}-sync-now`}>Sincronizar</Button>
        <Button onClick={() => void update(p)} disabled={!s.installed || updating} data-testid={`provider-${p}-update`}>Atualizar…</Button>
        {s.update.state !== 'idle' && <span role="status" data-testid={`provider-${p}-update-status`}>{UPDATE_TEXT[s.update.state]}{s.update.message ? `: ${s.update.message}` : ''}</span>}
      </div>
    </div>
  );
}
