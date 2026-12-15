import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { IPC, IPC_EVENTS, type IpcEvent } from '@shared/ipcChannels';
import type { DevFusionApi } from './api';

// API mínima: cada função usa um canal fixo. O renderer nunca recebe ipcRenderer
// nem consegue escolher canais. A validação dos argumentos acontece no main.
function subscribe<T>(event: IpcEvent, cb: (payload: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, payload: T) => cb(payload);
  ipcRenderer.on(event, listener);
  return () => { ipcRenderer.removeListener(event, listener); };
}

const api: DevFusionApi = Object.freeze({
  app: Object.freeze({
    getInfo: () => ipcRenderer.invoke(IPC.appGetInfo),
  }),
  settings: Object.freeze({
    getAll: () => ipcRenderer.invoke(IPC.settingsGetAll),
    set: (key: string, value: unknown) => ipcRenderer.invoke(IPC.settingsSet, { key, value }),
  }),
  doctor: Object.freeze({
    getReport: () => ipcRenderer.invoke(IPC.doctorGetReport),
    run: (checks?: unknown) => ipcRenderer.invoke(IPC.doctorRun, checks === undefined ? undefined : { checks }),
    onReport: (cb: (r: never) => void) => subscribe(IPC_EVENTS.doctorReport, cb),
  }),
  installer: Object.freeze({
    getMethods: (dependency: unknown) => ipcRenderer.invoke(IPC.installerGetMethods, { dependency }),
    getState: () => ipcRenderer.invoke(IPC.installerGetState),
    install: (methodId: unknown) => ipcRenderer.invoke(IPC.installerInstall, { methodId }),
    cancel: () => ipcRenderer.invoke(IPC.installerCancel),
    openSource: (methodId: unknown) => ipcRenderer.invoke(IPC.installerOpenSource, { methodId }),
    onState: (cb: (s: never) => void) => subscribe(IPC_EVENTS.installerState, cb),
  }),
  docs: Object.freeze({
    open: (docId: unknown) => ipcRenderer.invoke(IPC.docsOpen, { docId }),
  }),
  workspace: Object.freeze({
    get: () => ipcRenderer.invoke(IPC.workspaceGet),
    choose: () => ipcRenderer.invoke(IPC.workspaceChoose),
    onChanged: (cb: (i: never) => void) => subscribe(IPC_EVENTS.workspaceChanged, cb),
    openRecent: (id: unknown) => ipcRenderer.invoke(IPC.workspaceOpenRecent, { id }),
  }),
  agents: Object.freeze({
    list: () => ipcRenderer.invoke(IPC.agentsList),
    start: (agent: unknown, kind: unknown, cols: unknown, rows: unknown, permission?: unknown, worktreeId?: unknown, orchestrator?: unknown) => ipcRenderer.invoke(IPC.agentStart, { agent, kind, cols, rows, ...(permission === undefined ? {} : { permission }), ...(worktreeId === undefined ? {} : { worktreeId }), ...(orchestrator === undefined ? {} : { orchestrator }) }),
    interrupt: (agent: unknown) => ipcRenderer.invoke(IPC.agentInterrupt, { agent }),
    stop: (agent: unknown) => ipcRenderer.invoke(IPC.agentStop, { agent }),
    stopAll: () => ipcRenderer.invoke(IPC.agentsStopAll),
    onState: (cb: (i: never) => void) => subscribe(IPC_EVENTS.agentState, cb),
  }),
  terminal: Object.freeze({
    write: (agent: unknown, data: unknown) => ipcRenderer.invoke(IPC.terminalWrite, { agent, data }),
    resize: (agent: unknown, cols: unknown, rows: unknown) => ipcRenderer.invoke(IPC.terminalResize, { agent, cols, rows }),
    ack: (agent: unknown, bytes: unknown) => ipcRenderer.invoke(IPC.terminalAck, { agent, bytes }),
    replay: (agent: unknown) => ipcRenderer.invoke(IPC.terminalReplay, { agent }),
    onData: (cb: (p: never) => void) => subscribe(IPC_EVENTS.terminalData, cb),
  }),
  chat: Object.freeze({
    list: (limit?: unknown) => ipcRenderer.invoke(IPC.chatList, limit === undefined ? undefined : { limit }),
    send: (to: unknown, content: unknown) => ipcRenderer.invoke(IPC.chatSend, { to, content }),
    forward: (from: unknown, to: unknown, content: unknown) => ipcRenderer.invoke(IPC.chatForward, { from, to, content }),
    onMessage: (cb: (m: never) => void) => subscribe(IPC_EVENTS.chatMessage, cb),
  }),
  tasks: Object.freeze({
    list: () => ipcRenderer.invoke(IPC.tasksList),
    create: (input: unknown) => ipcRenderer.invoke(IPC.tasksCreate, input),
    preview: (taskId: unknown, action: unknown, notes?: unknown) => ipcRenderer.invoke(IPC.tasksPreview, { taskId, action, ...(notes === undefined ? {} : { notes }) }),
    send: (taskId: unknown, action: unknown, content: unknown) => ipcRenderer.invoke(IPC.tasksSend, { taskId, action, content }),
    decide: (taskId: unknown, decision: unknown, note?: unknown) => ipcRenderer.invoke(IPC.tasksDecide, { taskId, decision, ...(note === undefined ? {} : { note }) }),
    onUpdated: (cb: (t: never) => void) => subscribe(IPC_EVENTS.taskUpdated, cb),
  }),
  usage: Object.freeze({
    get: () => ipcRenderer.invoke(IPC.usageGet),
    refresh: () => ipcRenderer.invoke(IPC.usageRefresh),
    onChanged: (cb: (r: never) => void) => subscribe(IPC_EVENTS.usage, cb),
  }),
  git: Object.freeze({
    status: (location: unknown) => ipcRenderer.invoke(IPC.gitStatus, { location }),
    list: (location: unknown, rel: unknown) => ipcRenderer.invoke(IPC.explorerList, { location, rel }),
    fileDiff: (location: unknown, rel: unknown) => ipcRenderer.invoke(IPC.explorerDiff, { location, rel }),
    onFsChanged: (cb: () => void) => subscribe(IPC_EVENTS.fsChanged, cb),
  }),
  worktrees: Object.freeze({
    list: () => ipcRenderer.invoke(IPC.worktreesList),
    create: (name: unknown, baseRef: unknown, agent: unknown) => ipcRenderer.invoke(IPC.worktreesCreate, { name, baseRef, agent }),
    files: (id: unknown) => ipcRenderer.invoke(IPC.worktreesFiles, { id }),
    commit: (id: unknown, message: unknown) => ipcRenderer.invoke(IPC.worktreesCommit, { id, message }),
    checkMerge: (id: unknown) => ipcRenderer.invoke(IPC.worktreesCheckMerge, { id }),
    merge: (id: unknown) => ipcRenderer.invoke(IPC.worktreesMerge, { id }),
    revert: (id: unknown) => ipcRenderer.invoke(IPC.worktreesRevert, { id }),
    remove: (id: unknown, deleteBranch: unknown) => ipcRenderer.invoke(IPC.worktreesRemove, { id, deleteBranch }),
    openFolder: (id: unknown) => ipcRenderer.invoke(IPC.worktreesOpenFolder, { id }),
    onChanged: (cb: () => void) => subscribe(IPC_EVENTS.worktreesChanged, cb),
  }),
  editor: Object.freeze({
    read: (location: unknown, rel: unknown) => ipcRenderer.invoke(IPC.editorRead, { location, rel }),
    write: (location: unknown, rel: unknown, content: unknown, expectedMtimeMs: unknown, overwrite: unknown) => ipcRenderer.invoke(IPC.editorWrite, { location, rel, content, expectedMtimeMs, overwrite }),
  }),
  history: Object.freeze({
    overview: () => ipcRenderer.invoke(IPC.historyOverview),
    search: (query: unknown, limit: unknown) => ipcRenderer.invoke(IPC.historySearch, { query, limit }),
    sessions: () => ipcRenderer.invoke(IPC.historySessions),
    exportToFile: () => ipcRenderer.invoke(IPC.historyExport),
    deleteAll: () => ipcRenderer.invoke(IPC.historyDelete),
  }),
  dashboard: Object.freeze({
    get: () => ipcRenderer.invoke(IPC.dashboardGet),
  }),
  diagnostics: Object.freeze({
    exportToFile: () => ipcRenderer.invoke(IPC.diagnosticsExport),
    openLogsFolder: () => ipcRenderer.invoke(IPC.logsOpenFolder),
  }),
  updates: Object.freeze({
    get: () => ipcRenderer.invoke(IPC.updatesGet),
    check: () => ipcRenderer.invoke(IPC.updatesCheck),
    openRelease: () => ipcRenderer.invoke(IPC.updatesOpenRelease),
    onChanged: (cb: (s: never) => void) => subscribe(IPC_EVENTS.updates, cb),
  }),
  workers: Object.freeze({
    list: () => ipcRenderer.invoke(IPC.workersList),
    stop: (id: unknown) => ipcRenderer.invoke(IPC.workersStop, { id }),
    onChanged: (cb: (s: never) => void) => subscribe(IPC_EVENTS.workers, cb),
  }),
  budget: Object.freeze({
    get: () => ipcRenderer.invoke(IPC.budgetGet),
    restart: () => ipcRenderer.invoke(IPC.budgetRestart),
    onChanged: (cb: (s: never) => void) => subscribe(IPC_EVENTS.budget, cb),
  }),
  models: Object.freeze({
    get: () => ipcRenderer.invoke(IPC.modelsGet),
    sync: (provider?: unknown) => ipcRenderer.invoke(IPC.modelsSync, provider === undefined ? undefined : { provider }),
    update: (provider: unknown) => ipcRenderer.invoke(IPC.providersUpdate, { provider }),
    updateAll: () => ipcRenderer.invoke(IPC.providersUpdateAll),
    onChanged: (cb: (s: never) => void) => subscribe(IPC_EVENTS.models, cb),
  }),
  remote: Object.freeze({
    status: () => ipcRenderer.invoke(IPC.remoteStatus),
    pairStart: (profile: unknown) => ipcRenderer.invoke(IPC.remotePairStart, { profile }),
    pairCancel: () => ipcRenderer.invoke(IPC.remotePairCancel),
    revoke: (id: unknown) => ipcRenderer.invoke(IPC.remoteRevoke, { id }),
    disconnectAll: () => ipcRenderer.invoke(IPC.remoteDisconnectAll),
    connect: (address: unknown, port: unknown, code: unknown) => ipcRenderer.invoke(IPC.remoteConnect, { address, port, code }),
    open: (id: unknown) => ipcRenderer.invoke(IPC.remoteOpen, { id }),
    forget: (id: unknown) => ipcRenderer.invoke(IPC.remoteForget, { id }),
    onChanged: (cb: (s: never) => void) => subscribe(IPC_EVENTS.remote, cb),
  }),
} as DevFusionApi);

contextBridge.exposeInMainWorld('devfusion', api);
