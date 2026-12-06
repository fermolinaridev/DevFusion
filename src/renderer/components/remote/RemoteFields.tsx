import { useEffect, useState } from 'react';
import { DEFAULT_REMOTE_PORT, PROFILE_LABEL, type RemoteProfile } from '@shared/remote';
import { useAppStore } from '../../stores/appStore';
import { useRemoteStore } from '../../stores/remoteStore';
import { REMOTE_MACHINE } from '../../lib/remoteWindow';
import { Button } from '../ui/Modal';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'nunca');

/** Configurações → Acesso remoto (Fase 10): esta máquina atendendo outras e esta máquina controlando outra. */
export function RemoteFields() {
  if (REMOTE_MACHINE) {
    return (
      <fieldset className="flex flex-col gap-1">
        <legend className="mb-1 text-muted">Acesso remoto</legend>
        <p className="text-xs text-muted">Você está controlando {REMOTE_MACHINE} pela rede. O acesso remoto dela só é configurado sentado nela.</p>
      </fieldset>
    );
  }
  return (
    <>
      <ServerFields />
      <ClientFields />
    </>
  );
}

function ServerFields() {
  const remote = useAppStore((s) => s.settings.remoteAccess);
  const setSetting = useAppStore((s) => s.setSetting);
  const status = useRemoteStore((s) => s.status);
  const storeError = useRemoteStore((s) => s.error);
  const pair = useRemoteStore((s) => s.pair);
  const cancelPair = useRemoteStore((s) => s.cancelPair);
  const revoke = useRemoteStore((s) => s.revoke);
  const disconnectAll = useRemoteStore((s) => s.disconnectAll);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState(remote.deviceName);
  const [port, setPort] = useState(String(remote.port));
  const [now, setNow] = useState(Date.now());
  useEffect(() => { setName(remote.deviceName); setPort(String(remote.port)); }, [remote.deviceName, remote.port]);
  useEffect(() => { if (!status?.pairing) return; const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, [status?.pairing]);
  const save = (patch: Partial<typeof remote>) => void setSetting('remoteAccess', { ...remote, ...patch }).then(setError);
  const pairing = status?.pairing ?? null;
  const left = pairing ? Math.max(0, Math.round((new Date(pairing.expiresAt).getTime() - now) / 1000)) : 0;

  return (
    <fieldset className="flex flex-col gap-2" data-testid="remote-server">
      <legend className="mb-1 text-muted">Acesso pela rede de casa</legend>
      <p className="text-xs text-muted">
        Deixa o celular acompanhar os agentes, as tasks e o uso (e controlar o limite), e outro computador pareado controlar este DevFusion inteiro.
        Só funciona na rede local; conexões de fora são recusadas. Desligado, nenhuma porta é aberta.
      </p>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={remote.enabled} data-testid="remote-enabled" onChange={(e) => save({ enabled: e.target.checked })} />
        Ligar o acesso remoto
      </label>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <label htmlFor="remote-name">Nome desta máquina</label>
        <input id="remote-name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name !== remote.deviceName && save({ deviceName: name.trim() })}
          className="w-40 rounded border border-border bg-bg px-2 py-1" data-testid="remote-name" />
        <label htmlFor="remote-port">Porta</label>
        <input id="remote-port" type="number" min={1024} max={65535} value={port} onChange={(e) => setPort(e.target.value)} onBlur={() => Number(port) !== remote.port && save({ port: Number(port) || DEFAULT_REMOTE_PORT })}
          className="w-24 rounded border border-border bg-bg px-2 py-1" data-testid="remote-port" />
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={remote.keepAwake} data-testid="remote-keep-awake" onChange={(e) => save({ keepAwake: e.target.checked })} />
        Não deixar o computador dormir enquanto houver agentes rodando
      </label>

      {remote.enabled && status && (
        <div className="flex flex-col gap-2 rounded border border-border p-2 text-xs" data-testid="remote-server-status">
          {status.listening.length > 0
            ? <p>Escutando em <span className="font-mono">{status.listening.map((a) => `${a}:${status.port}`).join(', ')}</span> como <strong>{status.deviceName}</strong>.</p>
            : <p className="text-warn">Ainda não está escutando.</p>}
          {status.error && <p role="alert" className="text-warn">{status.error}</p>}
          {status.fingerprint && <p className="break-all text-muted">Certificado: <span className="font-mono">{status.fingerprint.slice(0, 47)}…</span></p>}
          <div className="flex flex-wrap gap-1.5">
            {(['celular', 'computador'] as RemoteProfile[]).map((p) => (
              <Button key={p} onClick={() => void pair(p)} disabled={status.listening.length === 0} data-testid={`remote-pair-${p}`}>Parear {PROFILE_LABEL[p].toLowerCase()}</Button>
            ))}
          </div>
          {pairing && (
            <div className="flex flex-col gap-1.5 rounded border border-accent p-2" data-testid="remote-pairing">
              <p><strong>Pareando {PROFILE_LABEL[pairing.profile].toLowerCase()}</strong> · expira em {left}s</p>
              {pairing.profile === 'celular' && pairing.qrDataUrl && (
                <>
                  <img src={pairing.qrDataUrl} alt="QR code para parear o celular" width={200} height={200} className="self-start rounded bg-white p-1" data-testid="remote-qr" />
                  <p className="text-muted">Leia com a câmera do celular. O navegador vai avisar que o certificado não é conhecido: confira que o endereço é o desta máquina e aceite.</p>
                </>
              )}
              <p>Código: <span className="font-mono text-base tracking-widest" data-testid="remote-code">{pairing.code}</span></p>
              <p className="text-muted">Endereço: <span className="font-mono">{pairing.urls.join('  ou  ')}</span></p>
              {pairing.profile === 'computador' && <p className="text-muted">No outro computador: Configurações → Controlar outra máquina, digite o endereço, a porta {status.port} e o código.</p>}
              <Button variant="ghost" onClick={() => void cancelPair()}>Cancelar</Button>
            </div>
          )}
          <div className="flex flex-col gap-1">
            <p className="text-muted">Aparelhos pareados</p>
            {status.devices.length === 0 && <p className="text-muted">Nenhum.</p>}
            {status.devices.map((d) => {
              const online = status.connections.some((c) => c.deviceId === d.id);
              return (
                <div key={d.id} className="flex items-center justify-between gap-2" data-testid="remote-device">
                  <span>{d.name} <span className="text-muted">· {PROFILE_LABEL[d.profile]} · último acesso {when(d.lastSeenAt)}</span>{online && <span className="ml-1 text-accent">· conectado</span>}</span>
                  <Button variant="ghost" onClick={() => { if (window.confirm(`Revogar ${d.name}? Ele perde o acesso na hora e precisa parear de novo.`)) void revoke(d.id); }} data-testid="remote-revoke">Revogar</Button>
                </div>
              );
            })}
            {status.connections.length > 0 && <Button variant="ghost" onClick={() => void disconnectAll()}>Desconectar todos agora</Button>}
          </div>
        </div>
      )}
      {(error || storeError) && <p role="alert" className="text-xs text-warn">{error ?? storeError}</p>}
    </fieldset>
  );
}

function ClientFields() {
  const status = useRemoteStore((s) => s.status);
  const connect = useRemoteStore((s) => s.connect);
  const open = useRemoteStore((s) => s.open);
  const forget = useRemoteStore((s) => s.forget);
  const storeError = useRemoteStore((s) => s.error);
  const [address, setAddress] = useState('');
  const [port, setPort] = useState(String(DEFAULT_REMOTE_PORT));
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const submit = async () => {
    setBusy(true); setMsg(null);
    const err = await connect(address.trim(), Number(port), code.trim().toUpperCase());
    setBusy(false);
    if (err) setMsg(err); else { setCode(''); setMsg('Pareado. Use "Abrir" para controlar a outra máquina.'); }
  };
  return (
    <fieldset className="flex flex-col gap-2" data-testid="remote-client">
      <legend className="mb-1 text-muted">Controlar outra máquina</legend>
      <p className="text-xs text-muted">Na outra máquina, ligue o acesso remoto e clique em "Parear computador". Depois digite aqui o endereço e o código que aparecerem lá.</p>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="192.168.0.10" spellCheck={false} className="w-36 rounded border border-border bg-bg px-2 py-1 font-mono" data-testid="remote-connect-address" aria-label="Endereço da outra máquina" />
        <input type="number" value={port} onChange={(e) => setPort(e.target.value)} className="w-24 rounded border border-border bg-bg px-2 py-1" data-testid="remote-connect-port" aria-label="Porta" />
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="CÓDIGO" maxLength={8} spellCheck={false} className="w-28 rounded border border-border bg-bg px-2 py-1 font-mono uppercase tracking-widest" data-testid="remote-connect-code" aria-label="Código de pareamento" />
        <Button onClick={() => void submit()} disabled={busy || !address.trim() || code.trim().length !== 8} data-testid="remote-connect">{busy ? 'Pareando…' : 'Parear'}</Button>
      </div>
      {msg && <p role="status" className="text-xs text-muted" data-testid="remote-connect-msg">{msg}</p>}
      {(status?.servers ?? []).map((s) => (
        <div key={s.id} className="flex items-center justify-between gap-2 text-xs" data-testid="remote-known">
          <span>{s.name} <span className="font-mono text-muted">{s.address}:{s.port}</span>{s.connected && <span className="ml-1 text-accent">· aberta</span>}</span>
          <span className="flex gap-1">
            <Button onClick={() => void open(s.id)} data-testid="remote-open">Abrir</Button>
            <Button variant="ghost" onClick={() => { if (window.confirm(`Esquecer ${s.name}? Para controlar de novo será preciso parear.`)) void forget(s.id); }}>Esquecer</Button>
          </span>
        </div>
      ))}
      {storeError && <p role="alert" className="text-xs text-warn">{storeError}</p>}
    </fieldset>
  );
}
