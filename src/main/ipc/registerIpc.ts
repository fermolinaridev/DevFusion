import { ipcMain, type BrowserWindow, type WebContents } from 'electron';
import { IPC_CHANNELS, type IpcChannel } from '@shared/ipcChannels';
import type { IpcHandlers, IpcResult } from '@shared/ipcContracts';
import type { Logger } from '../logging/logger';
import { isTrustedFrame } from '../security/electronSecurity';
import { createIpcRouter } from './ipcRouter';

/** Janela que controla outra máquina (Fase 10): as chamadas dela vão pela rede, não para os handlers locais. */
export interface RemoteWindowRoute {
  window: BrowserWindow;
  forward: (channel: IpcChannel, arg: unknown) => Promise<IpcResult<unknown>>;
}

export function registerIpc(handlers: IpcHandlers, getWindow: () => BrowserWindow | null, log: Logger, remoteRoute: (sender: WebContents) => RemoteWindowRoute | null = () => null) {
  const dispatch = createIpcRouter(handlers, log);
  for (const channel of IPC_CHANNELS) {
    ipcMain.handle(channel, (event, arg: unknown) => {
      const route = remoteRoute(event.sender);
      if (route) {
        if (!isTrustedFrame(event.senderFrame, route.window)) return { ok: false, error: { code: 'FORBIDDEN_SENDER', message: 'Remetente não autorizado' } };
        return route.forward(channel, arg);
      }
      return dispatch(channel, { isTrustedSender: isTrustedFrame(event.senderFrame, getWindow()) }, arg);
    });
  }
  return dispatch;
}
