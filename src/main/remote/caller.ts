import { AsyncLocalStorage } from 'node:async_hooks';
import type { RemoteProfile } from '@shared/remote';

/** Quem fez a chamada pela rede. Disponível dentro do handler (ex.: para mostrar a confirmação no lugar certo). */
export interface RemoteCaller {
  deviceId: string;
  name: string;
  profile: RemoteProfile;
  /** Mostra a confirmação na máquina de quem está controlando; sem resposta em 5 min = recusado. */
  confirm: (title: string, message: string, details: string[], okLabel: string) => Promise<boolean>;
}

export const remoteCaller = new AsyncLocalStorage<RemoteCaller>();
