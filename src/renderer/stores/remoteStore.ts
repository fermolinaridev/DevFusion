import { create } from 'zustand';
import type { RemoteProfile, RemoteStatus } from '@shared/remote';
import { unwrap } from '../lib/ipc';
import { REMOTE_MACHINE } from '../lib/remoteWindow';

interface RemoteStoreState {
  status: RemoteStatus | null;
  error: string | null;
  init(): () => void;
  pair(profile: RemoteProfile): Promise<void>;
  cancelPair(): Promise<void>;
  revoke(id: string): Promise<void>;
  disconnectAll(): Promise<void>;
  connect(address: string, port: number, code: string): Promise<string | null>;
  open(id: string): Promise<void>;
  forget(id: string): Promise<void>;
}

const run = async (set: (p: Partial<RemoteStoreState>) => void, fn: () => Promise<RemoteStatus | null>) => {
  try { const status = await fn(); set(status ? { status, error: null } : { error: null }); }
  catch (e) { set({ error: (e as Error).message }); }
};

export const useRemoteStore = create<RemoteStoreState>((set) => ({
  status: null,
  error: null,
  init() {
    // A janela que controla outra máquina não gerencia o acesso remoto de lá.
    if (REMOTE_MACHINE) return () => undefined;
    const off = window.devfusion.remote.onChanged((status) => set({ status }));
    void run(set, () => unwrap(window.devfusion.remote.status()));
    return off;
  },
  pair: (profile) => run(set, async () => { const r = await unwrap(window.devfusion.remote.pairStart(profile)); if (!r.ok) throw new Error(r.reason); return r.value; }),
  cancelPair: () => run(set, () => unwrap(window.devfusion.remote.pairCancel())),
  revoke: (id) => run(set, () => unwrap(window.devfusion.remote.revoke(id))),
  disconnectAll: () => run(set, () => unwrap(window.devfusion.remote.disconnectAll())),
  async connect(address, port, code) {
    try {
      const r = await unwrap(window.devfusion.remote.connect(address, port, code));
      if (!r.ok) return r.reason;
      set({ status: await unwrap(window.devfusion.remote.status()) });
      return null;
    } catch (e) { return (e as Error).message; }
  },
  open: (id) => run(set, async () => { const r = await unwrap(window.devfusion.remote.open(id)); if (!r.ok) throw new Error(r.reason); return null; }),
  forget: (id) => run(set, () => unwrap(window.devfusion.remote.forget(id))),
}));
