import { PROFILE_LABEL } from '@shared/remote';
import { useRemoteStore } from '../../stores/remoteStore';
import { REMOTE_MACHINE } from '../../lib/remoteWindow';

/**
 * Faixa do acesso remoto: na janela remota diz qual máquina você está controlando; na janela local mostra
 * quem está conectado nesta máquina agora, com o botão para derrubar todos.
 */
export function RemoteBanner() {
  const status = useRemoteStore((s) => s.status);
  const disconnectAll = useRemoteStore((s) => s.disconnectAll);
  if (REMOTE_MACHINE) {
    return (
      <div role="status" className="flex items-center gap-2 border-b border-accent bg-accent px-3 py-1 text-xs font-medium text-accent-contrast" data-testid="remote-window-banner">
        Você está controlando <strong>{REMOTE_MACHINE}</strong> pela rede. Tudo o que fizer aqui acontece lá.
      </div>
    );
  }
  const conns = status?.connections ?? [];
  if (conns.length === 0) return null;
  return (
    <div role="status" className="flex items-center gap-2 border-b border-border bg-surface-2 px-3 py-1 text-xs" data-testid="remote-connected-banner">
      <span className="font-medium text-accent">Conectado pela rede:</span>
      <span className="min-w-0 flex-1 truncate">{conns.map((c) => `${c.name} (${PROFILE_LABEL[c.profile].toLowerCase()}, ${c.address})`).join(' · ')}</span>
      <button className="rounded border border-border px-2 py-0.5 hover:bg-surface" onClick={() => void disconnectAll()} data-testid="remote-disconnect-all">Desconectar</button>
    </div>
  );
}
