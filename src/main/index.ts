import { app, BrowserWindow, dialog, Notification, powerSaveBlocker, safeStorage, session } from 'electron';
import QRCode from 'qrcode';
import { writeFile } from 'node:fs/promises';
import type { GitLocation, RepoStatus } from '@shared/git';
import * as nodePty from 'node-pty';
import { statfs } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { InstallMethod } from '@shared/doctor';
import { IPC, IPC_EVENTS, type IpcEvent } from '@shared/ipcChannels';
import type { AppInfo, IpcHandlers } from '@shared/ipcContracts';
import type { Settings } from '@shared/settings';
import { AGENT_NAMES, AGENT_SHORT } from '@shared/agentIds';
import { AgentService } from './agents/AgentService';
import { ApprovalRepository } from './database/repositories/ApprovalRepository';
import { MessageRepository } from './database/repositories/MessageRepository';
import { TaskRepository } from './database/repositories/TaskRepository';
import { LoopGuard } from './orchestrator/LoopGuard';
import { BusError, MessageBus } from './orchestrator/MessageBus';
import { TaskError, TaskScheduler } from './orchestrator/TaskScheduler';
import { GitManager } from './workspace/GitManager';
import { WorktreeRepository } from './database/repositories/WorktreeRepository';
import { ExplorerError, listDir, watchTree } from './workspace/FileExplorer';
import { GitOpError, WorktreeManager } from './workspace/WorktreeManager';
import { readTextFile, writeTextFile } from './workspace/FileEditor';
import { HistoryService } from './history/HistoryService';
import { Notifier } from './system/Notifier';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { ClaudeStatuslineBridge } from './usage/ClaudeStatuslineBridge';
import { readCodexUsage } from './usage/CodexUsageReader';
import { readAntigravityUsage } from './usage/AntigravityUsageReader';
import { UsageService } from './usage/UsageService';
import { migrate, openDatabase, quarantineDatabase, sqliteVersion, type Db } from './database/Database';
import { AuditLogRepository } from './database/repositories/AuditLogRepository';
import { DependencyRepository } from './database/repositories/DependencyRepository';
import { SessionRepository } from './database/repositories/SessionRepository';
import { SettingsRepository } from './database/repositories/SettingsRepository';
import { WorkspaceRepository } from './database/repositories/WorkspaceRepository';
import { registerIpc, type RemoteWindowRoute } from './ipc/registerIpc';
import { RemoteHub } from './remote/RemoteHub';
import { remoteCaller } from './remote/caller';
import { configureLogFile, createLogger, tailLog } from './logging/logger';
import { hardenSession, hardenWindow, rendererEntry, secureWebPreferences } from './security/electronSecurity';
import { defaultConnectivityTargets, tlsProbe } from './system/checks';
import { DependencyInstaller } from './system/DependencyInstaller';
import { DOC_URLS, INSTALL_CATALOG } from './system/InstallCatalog';
import { PlatformDetector } from './system/PlatformDetector';
import { probePty } from './terminal/ptyProbe';
import { aiMemoryRunCommand, aiMemorySupports } from './agents/aiMemory';
import { leadArgs, orchestratorPaths, prepareOrchestrator } from './orchestrator/DevOrchestrator';
import { WorkerMonitor } from './orchestrator/WorkerMonitor';
import { WorkerBroker } from './orchestrator/WorkerBroker';
import { resolveSpend } from '@shared/spend';
import { leadSlot } from '@shared/orchestrator';
import { WeeklyBudget } from './usage/WeeklyBudget';
import { UpdateChecker } from './updates/UpdateChecker';
import { ModelCatalogRepository } from './database/repositories/ModelCatalogRepository';
import { ProviderService } from './models/ProviderService';
import { ORCH_AGENTS, type OrchAgentId } from '@shared/agentIds';
import { configureExternalOpen, openExternalUrl, openLocalPath } from './system/externalOpen';
import { runCommand } from './system/ProcessRunner';
import { SystemDoctor } from './system/SystemDoctor';
import { WorkspaceError, WorkspaceManager } from './workspace/WorkspaceManager';

const log = createLogger('main');
/** Espaço livre mínimo no volume de dados (política do DevFusion). */
const MIN_FREE_DISK_BYTES = Number(process.env['DEVFUSION_MIN_FREE_DISK_BYTES'] ?? 1024 ** 3);

// Exceções não tratadas no main: registradas (sanitizadas) em vez de derrubar o app em silêncio.
process.on('uncaughtException', (e) => log.error('Exceção não tratada no processo main', e));
process.on('unhandledRejection', (e) => log.error('Promessa rejeitada sem tratamento no processo main', e));

// Sandbox em todos os renderers (além do sandbox configurado por janela).
app.enableSandbox();
// Variáveis só para testes/desenvolvimento: ignoradas no app empacotado.
if (app.isPackaged) for (const k of ['DEVFUSION_NPM_REGISTRY', 'DEVFUSION_TOOL_PATH', 'DEVFUSION_CONNECTIVITY_TARGETS', 'DEVFUSION_MIN_FREE_DISK_BYTES', 'DEVFUSION_USER_DATA_DIR', 'DEVFUSION_SUPPRESS_EXTERNAL_OPEN', 'DEVFUSION_UPDATE_FEED', 'DEVFUSION_REMOTE_BIND', 'DEVFUSION_TEST_PLAIN_SECRETS']) delete process.env[k];
configureExternalOpen({ suppress: process.env['DEVFUSION_SUPPRESS_EXTERNAL_OPEN'] === '1', log });

// Diretório de dados alternativo (usado pelos testes E2E para isolamento).
const userDataOverride = process.env['DEVFUSION_USER_DATA_DIR'];
if (userDataOverride && isAbsolute(userDataOverride)) app.setPath('userData', userDataOverride);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let mainWindow: BrowserWindow | null = null;
  let db: Db | null = null;
  let agents: AgentService | null = null;
  let usage: UsageService | null = null;
  let workerMonitor: WorkerMonitor | null = null;
  let workerBroker: WorkerBroker | null = null;
  let remoteHub: RemoteHub | null = null;
  /** Janelas que controlam outra máquina (webContents.id → rota pela rede). */
  const remoteWindows = new Map<number, RemoteWindowRoute & { serverId: string }>();
  let quitting = false;
  /** App encerrando (qualquer motivo): não recarregar o renderer. */
  let appQuitting = false;
  /** Quedas recentes do renderer, para não entrar em laço de recargas. */
  const rendererCrashes: number[] = [];

  const send = (event: IpcEvent, payload: unknown) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(event, payload);
    // Acesso pela rede de casa (Fase 10): os mesmos eventos vão para os aparelhos conectados.
    remoteHub?.broadcast(event, payload);
  };

  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });

  app.whenReady().then(async () => {
    hardenSession(log);

    const userData = app.getPath('userData');
    const logDir = join(userData, 'logs');
    configureLogFile(logDir);
    log.info(`DevFusion ${app.getVersion()} iniciando`, { platform: process.platform, arch: process.arch, electron: process.versions.electron });
    const dbFile = join(userData, 'devfusion.sqlite');
    let schemaVersion: number;
    try {
      db = openDatabase(dbFile);
      schemaVersion = migrate(db);
    } catch (e) {
      // Banco ilegível ou mais novo que o app: nunca apagar; oferecer mover para o lado.
      log.error('Banco de dados ilegível; o arquivo foi preservado', { file: dbFile, error: (e as Error).message });
      try { db?.close(); } catch { /* ignore */ }
      db = null;
      const { response } = await dialog.showMessageBox({
        type: 'error', title: 'DevFusion', message: 'Não foi possível abrir o banco de dados local.',
        detail: `${(e as Error).message}\n\nArquivo: ${dbFile}\n\nO arquivo não foi alterado. Você pode sair e investigar, ou mover o arquivo para o lado (renomeado, nada é apagado) e começar com um banco novo.`,
        buttons: ['Sair', 'Mover e começar do zero'], defaultId: 0, cancelId: 0, noLink: true,
      });
      if (response === 1) { const moved = quarantineDatabase(dbFile); log.warn('Banco movido para o lado', { moved }); app.relaunch(); }
      app.exit(response === 1 ? 0 : 1);
      return;
    }
    log.info(`Banco pronto (schema v${schemaVersion})`, { file: dbFile });
    const audit = new AuditLogRepository(db);
    const settings = new SettingsRepository(db, audit, (key) => log.warn('Configuração inválida ignorada; usando padrão', { key }));
    const dependencies = new DependencyRepository(db);
    const sqlite = sqliteVersion(db);

    const history = new HistoryService(db);
    const removed = history.applyRetention(settings.getAll().historyRetentionDays);
    if (removed > 0) log.info('Retenção do histórico aplicada', { mensagensRemovidas: removed });
    const notifier = new Notifier({
      isSupported: () => Notification.isSupported(),
      show: (title, body) => new Notification({ title, body, silent: false }).show(),
      windowFocused: () => Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isFocused()),
      settings: () => settings.getAll().notifications,
    });
    const sessions = new SessionRepository(db);
    const stale = sessions.markStaleAsDisconnected();
    if (stale > 0) log.info('Sessões da execução anterior marcadas como desconectadas', { count: stale });

    const lastAuth = new Map<OrchAgentId, string>();
    let providers: ProviderService | null = null;
    const detector = new PlatformDetector();
    const workspaceRepo = new WorkspaceRepository(db);
    const workspace = new WorkspaceManager(workspaceRepo, detector, runCommand, () => detector.locate('git', settings.getAll().cliPaths.git).found?.path ?? null);
    const connectivityTargets = defaultConnectivityTargets(process.env);
    const doctor = new SystemDoctor({
      context: () => ({
        detector,
        run: runCommand,
        cliPaths: settings.getAll().cliPaths,
        userDataDir: userData,
        workspacePath: workspace.currentPath(),
        minFreeDiskBytes: MIN_FREE_DISK_BYTES,
        freeDiskBytes: async (dir) => { const s = await statfs(dir); return Number(s.bavail) * Number(s.bsize); },
        connect: tlsProbe,
        connectivityTargets,
        ptyProbe: () => probePty({ spawn: nodePty.spawn, platform: process.platform, env: detector.childEnv(), cwd: userData }),
      }),
      persist: (results) => dependencies.saveAll(results),
      onReport: (report) => {
        send(IPC_EVENTS.doctorReport, report);
        // Troca de conta (login, logout ou outra conta): ressincroniza os modelos daquele provedor.
        for (const p of ORCH_AGENTS) {
          const auth = report.results.find((r) => r.id === `${p}-auth`)?.state;
          if (!auth || auth === 'unknown') continue;
          const before = lastAuth.get(p);
          lastAuth.set(p, auth);
          if (before !== undefined && before !== auth) { log.info('Conta mudou; sincronizando modelos', { provider: p, before, after: auth }); void providers?.sync(p); }
        }
      },
    });

    const installer = new DependencyInstaller({
      detector,
      run: runCommand,
      confirm: (method) => confirmInstall(mainWindow, method),
      revalidate: (checks) => doctor.run(checks),
      audit: (action, target, metadata) => audit.record(action, target, metadata),
      onState: (state) => {
        send(IPC_EVENTS.installerState, state);
        if ((state.status === 'succeeded' || state.status === 'failed') && state.dependency) {
          notifier.notify('installDone', state.status === 'succeeded' ? 'Instalação concluída' : 'Instalação falhou', `${state.dependency}: ${state.message ?? ''}`.slice(0, 200), `install:${state.methodId}:${Date.now()}`);
        }
      },
    });

    // Uso dos planos (decisão do usuário): Codex por leitura no App Server; Claude pela statusline oficial.
    const claudeUsage = new ClaudeStatuslineBridge(join(userData, 'usage'), () => {
      const node = detector.locate('node').found?.path;
      if (node) return { executable: node, runAsNodeEnv: false };
      // Sem Node externo, o Electron só roda o script em desenvolvimento (POSIX): no app empacotado a
      // Fuse RunAsNode está desligada e o executável abriria o app. No Windows, sem Node, não há statusline.
      return process.platform === 'win32' || app.isPackaged ? null : { executable: process.execPath, runAsNodeEnv: true };
    });
    // Dev Orchestrator (Fase 9): o DevFusion só observa os workers que o agente oficial dispara.
    const orchPaths = orchestratorPaths(userData);
    const workers = new WorkerMonitor({ eventsDir: orchPaths.eventsDir, emit: (s) => send(IPC_EVENTS.workers, s), shorten: (p) => detector.shortenHome(p), log });
    workerMonitor = workers;
    // Antigravity no centro: os pedidos de worker chegam por arquivo e o DevFusion roda os scripts (ver WorkerBroker).
    const broker = new WorkerBroker({
      requestsDir: orchPaths.requestsDir,
      shPath: () => detector.locateSh(settings.getAll().cliPaths.git),
      scripts: { codex: orchPaths.scriptPath, antigravity: orchPaths.agyScriptPath },
      env: () => detector.childEnv(),
      log,
    });
    workerBroker = broker;
    const agentService = new AgentService({
      extraAgentArgs: { claude: () => claudeUsage.settingsArgs() },
      orchestratorArgs: (agent, cwd) => {
        const s = settings.getAll();
        const shPath = detector.locateSh(s.cliPaths.git);
        if (!shPath) throw new Error('O Dev Orchestrator precisa do Git for Windows (Git Bash). Instale o Git pelo System Doctor e tente de novo.');
        const orch = resolveSpend(s.orchestrator);
        const ctx = {
          settings: orch, ...orchPaths, workspacePath: cwd, shPath,
          weeklyBudgetPercent: s.weeklyBudget.enabled ? s.weeklyBudget.percent : null,
          codexPath: detector.locate('codex', s.cliPaths.codex).found?.path ?? null,
          agyPath: detector.locate('agy', s.cliPaths.antigravity).found?.path ?? null,
          // O ai-memory só tem harness para Claude e Codex: com o Antigravity no centro, fica de fora.
          aiMemoryPath: s.aiMemory.runAgents && aiMemorySupports(agent) ? detector.locate('ai-memory').found?.path ?? null : null,
        };
        prepareOrchestrator(ctx);
        syncWorkerBlocks();
        workers.begin(agent, orch);
        if (agent === 'antigravity') broker.begin(); else broker.end();
        const lead = leadSlot(orch, agent);
        audit.record('orchestrator.start', agent, { model: lead.model, effort: lead.effort, spend: orch.spend, eco: orch.eco, aiMemory: Boolean(ctx.aiMemoryPath) });
        log.info('Orquestrador iniciando', { lead: agent, model: lead.model, effort: lead.effort, spend: orch.spend, eco: orch.eco, codexWorkers: Boolean(ctx.codexPath), agyWorkers: Boolean(ctx.agyPath), aiMemory: Boolean(ctx.aiMemoryPath) });
        return leadArgs(ctx, agent, agent === 'claude' ? claudeUsage.statusLineSetting() : null);
      },
      onOrchestratorExit: (agent) => {
        const stopped = workers.stopAll();
        broker.end();
        workers.end();
        log.info('Orquestrador encerrado', { lead: agent, workersEncerrados: stopped });
      },
      // Integração opcional (desligada por padrão): Claude e Codex iniciados via `ai-memory run`.
      wrapAgentLaunch: (agent, exe, args) => {
        // O ai-memory só tem harness para Claude Code e Codex: o Antigravity sempre inicia direto.
        if (!settings.getAll().aiMemory.runAgents || !aiMemorySupports(agent)) return null;
        const mem = detector.locate('ai-memory').found;
        if (!mem) throw new Error('A integração com o ai-memory está ligada, mas o ai-memory não foi encontrado. Instale pelo System Doctor ou desligue em Configurações.');
        return aiMemoryRunCommand(mem.path, agent, exe, args);
      },
      detector,
      ptyFactory: nodePty,
      configuredPaths: () => { const p = settings.getAll().cliPaths; return { claude: p.claude, codex: p.codex, antigravity: p.antigravity }; },
      doctorResult: (id) => doctor.getReport().results.find((r) => r.id === id) ?? null,
      workspacePath: () => workspace.currentPath(),
      revalidate: (checks) => doctor.run(checks),
      emitState: (info) => send(IPC_EVENTS.agentState, info),
      emitData: (agent, data) => send(IPC_EVENTS.terminalData, { agent, data }),
      // Log sanitizado (redact) para diagnosticar encerramentos inesperados das CLIs.
      onExitDiagnostics: (d) => {
        log.info(`Agente ${d.agent} encerrou`, d);
        if (d.kind === 'agent' && !d.stoppedByUser && d.exitCode !== 0) notifier.notify('agentFailed', `${AGENT_NAMES[d.agent]} encerrou com erro`, `O processo terminou com código ${d.exitCode}.`);
      },
      onSessionCreated: (id, agent, kind) => {
        const wsId = workspace.currentId();
        if (kind === 'agent' && wsId) sessions.create(id, wsId, agent, 'running');
        audit.record('agent.start', agent, { kind });
      },
      onSessionEnded: (id, status, kind) => {
        if (kind === 'agent') { try { sessions.setState(id, status); } catch { /* sessão sem registro */ } }
      },
    });
    agents = agentService;
    // Limite de gasto semanal: só os números oficiais de uso decidem; nada é lido da saída dos agentes.
    const budget: WeeklyBudget = new WeeklyBudget({
      file: join(userData, 'usage', 'weekly-budget.json'),
      settings: () => settings.getAll().weeklyBudget,
      emit: (s) => { syncWorkerBlocks(); send(IPC_EVENTS.budget, s); },
      onStop: (agent, reason, s) => {
        const spent = s.providers[agent].spent;
        audit.record('budget.stop', agent, { reason, spent, percent: s.percent });
        log.info('Limite semanal: encerrando agente', { agent, reason, spent, percent: s.percent });
        if (agent !== 'claude') workers.stopAll(agent);
        // Login em andamento não gasta cota: só sessões de agente são encerradas.
        const session = agentService.list().find((a) => a.agent === agent);
        if (session?.status === 'running' && session.kind === 'agent') void agentService.stop(agent).catch((e) => log.error('Limite semanal: falha ao encerrar', e));
        notifier.notify('usageHigh', `${AGENT_NAMES[agent]} parado pelo limite semanal`, `Usou ${spent}% dos ${s.percent}% que você liberou.`);
      },
    });
    /** Os scripts dos workers consultam estes arquivos: cobrem workers disparados por qualquer orquestrador. */
    function syncWorkerBlocks(): void {
      for (const [agent, path] of [['codex', orchPaths.codexBlockPath], ['antigravity', orchPaths.agyBlockPath]] as const) {
        try {
          if (budget.blocked(agent)) { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, ''); }
          else rmSync(path, { force: true });
        } catch (e) { log.error(`Limite semanal: falha ao atualizar o bloqueio do ${AGENT_NAMES[agent]}`, e); }
      }
    }
    const usageService = new UsageService({
      readCodex: () => readCodexUsage({ codexPath: () => detector.locate('codex', settings.getAll().cliPaths.codex).found?.path ?? null, env: () => detector.childEnv() }),
      readAntigravity: () => readAntigravityUsage({ agyPath: () => detector.locate('agy', settings.getAll().cliPaths.antigravity).found?.path ?? null, env: () => detector.childEnv() }),
      claude: claudeUsage,
      emit: (report) => {
        send(IPC_EVENTS.usage, report);
        budget.observe(report);
        for (const u of [report.claude, report.codex, report.antigravity]) for (const w of u.windows) {
          if (u.status === 'ok' && w.usedPercent >= 90) notifier.notify('usageHigh', `${AGENT_SHORT[u.provider]}: ${w.usedPercent}% da janela ${w.label}`, w.resetsAt ? `Reinicia em ${new Date(w.resetsAt).toLocaleString()}.` : 'Reinício não informado.', `usage:${u.provider}:${w.windowMinutes}:${w.resetsAt}`);
        }
      },
    });
    usage = usageService;
    // Com o limite ligado e o Codex trabalhando, a leitura de 5 min seria lenta demais para parar a tempo.
    setInterval(() => {
      if (settings.getAll().weeklyBudget.enabled && (agentService.isRunning('codex') || agentService.isRunning('antigravity') || workers.hasRunning())) void usageService.refresh().catch(() => undefined);
    }, 30_000).unref();

    const gitPath = () => detector.locate('git', settings.getAll().cliPaths.git).found?.path ?? null;
    const guard = new LoopGuard();
    const bus = new MessageBus({
      repo: new MessageRepository(db),
      guard,
      workspaceId: () => workspace.currentId(),
      isRunning: (a) => agentService.isRunning(a),
      deliver: (a, text) => agentService.adapter(a).sendMessage(text),
      emit: (msg) => send(IPC_EVENTS.chatMessage, msg),
    });
    const git = new GitManager(runCommand, gitPath, () => detector.childEnv());
    const worktrees = new WorktreeManager({
      run: runCommand, gitPath, env: () => detector.childEnv(), repo: new WorktreeRepository(db),
      worktreesDir: join(userData, 'worktrees'), shorten: (p) => detector.shortenHome(p),
      audit: (action, target, metadata) => audit.record(action, target, metadata),
    });
    const wsRef = () => { const id = workspace.currentId(); const path = workspace.currentPath(); return id && path ? { id, path } : null; };
    const requireWs = () => { const w = wsRef(); if (!w) throw new GitOpError('Selecione um workspace.'); return w; };
    const locationPath = (loc: GitLocation) => (loc.kind === 'root' ? requireWs().path : worktrees.activePath(requireWs(), loc.id));
    // Monitoramento: raiz + worktrees ativos; avisa o renderer para atualizar Explorer/Git.
    let stopWatchers: Array<() => void> = [];
    const rewatch = async () => {
      stopWatchers.forEach((f) => f());
      stopWatchers = [];
      const w = wsRef();
      if (!w) return;
      const notify = () => send(IPC_EVENTS.fsChanged, {});
      stopWatchers.push(watchTree(w.path, notify));
      for (const wt of await worktrees.list(w)) if (wt.present && wt.status !== 'removed') stopWatchers.push(watchTree(worktrees.activePath(w, wt.id), notify));
    };
    const worktreesChanged = async () => { await rewatch(); send(IPC_EVENTS.worktreesChanged, {}); };
    const chatReload = async () => { const ws = wsRef(); if (ws) send(IPC_EVENTS.workspaceChanged, await workspace.info()); };
    const tasks = new TaskScheduler({
      repo: new TaskRepository(db),
      approvals: new ApprovalRepository(db),
      bus,
      guard,
      workspace: () => { const id = workspace.currentId(); const path = workspace.currentPath(); return id && path ? { id, path } : null; },
      maxRounds: () => settings.getAll().maxReviewRounds,
      snapshot: (task) => {
        const ws = requireWs();
        if (task.worktreeId) { const b = worktrees.baseOf(ws, task.worktreeId); return git.reviewSnapshot(b.path, b.baseSha); }
        return git.reviewSnapshot(ws.path);
      },
      agentCwd: (a) => agentService.adapter(a).runningCwd(),
      worktreePath: (id) => { try { return worktrees.activePath(requireWs(), id); } catch { return null; } },
      audit: (action, target, metadata) => audit.record(action, target, metadata),
      emit: (task) => send(IPC_EVENTS.taskUpdated, task),
    });
    async function openWorkspace(path: string): Promise<{ ok: true; value: Awaited<ReturnType<typeof workspace.info>> } | { ok: false; reason: string }> {
      if (agentService.list().some((a) => a.status === 'running')) return { ok: false, reason: 'Encerre os agentes antes de trocar de workspace.' };
      try {
        const info = await workspace.open(path);
        await worktreesChanged();
        settings.set('lastWorkspaceId', info.id);
        send(IPC_EVENTS.workspaceChanged, info);
        audit.record('workspace.open', info.id, {});
        void doctor.run(['workspace']);
        return { ok: true, value: info };
      } catch (e) {
        if (e instanceof WorkspaceError) return { ok: false, reason: e.message };
        throw e;
      }
    }

    /** Erros esperados (regras de negócio) viram mensagem para o usuário; o resto é erro interno. */
    const expected = <T>(fn: () => T): { ok: true; value: T } | { ok: false; reason: string } => {
      try { return { ok: true, value: fn() }; }
      catch (e) { if (e instanceof BusError || e instanceof TaskError || e instanceof GitOpError || e instanceof ExplorerError) return { ok: false, reason: e.message }; throw e; }
    };
    const expectedAsync = async <T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> => {
      try { return { ok: true, value: await fn() }; }
      catch (e) { if (e instanceof BusError || e instanceof TaskError || e instanceof GitOpError || e instanceof ExplorerError) return { ok: false, reason: e.message }; throw e; }
    };
    await workspace.restore(settings.getAll().lastWorkspaceId);
    await rewatch();

    // Aviso de atualização (Fase 8): só leitura do GitHub Releases, sem login e sem download.
    const updates = new UpdateChecker({
      currentVersion: app.getVersion(),
      feedUrl: process.env['DEVFUSION_UPDATE_FEED'] || undefined,
      enabled: () => settings.getAll().updateCheck,
      onChange: (s) => send(IPC_EVENTS.updates, s),
      fetchJson: async (url, signal) => {
        // Sessão própria, só em memória: a sessão do renderer continua bloqueando toda rede externa.
        const res = await session.fromPartition('devfusion-update-check', { cache: false }).fetch(url, { signal, headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'DevFusion-update-check' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      },
    });

    // Catálogo de modelos e atualização das CLIs (docs/23-MODELOS-PROVEDORES.md).
    const toolOf = { claude: 'claude', codex: 'codex', antigravity: 'agy' } as const;
    const authOf = (p: OrchAgentId) => {
      const st = doctor.getReport().results.find((r) => r.id === `${p}-auth`)?.state;
      return st === 'ok' ? 'ok' as const : st === 'unauthenticated' ? 'missing' as const : 'unknown' as const;
    };
    const providerService = new ProviderService({
      repo: new ModelCatalogRepository(db),
      run: runCommand,
      locate: (p) => detector.locate(toolOf[p], settings.getAll().cliPaths[p]).found?.path ?? null,
      locateTool: (t) => detector.locate(t).found?.path ?? null,
      env: () => detector.childEnv(),
      networkEnabled: () => settings.getAll().updateCheck,
      registry: process.env['DEVFUSION_NPM_REGISTRY'] || undefined,
      fetchJson: async (url, signal) => {
        const res = await session.fromPartition('devfusion-update-check', { cache: false }).fetch(url, { signal, headers: { Accept: 'application/json', 'User-Agent': 'DevFusion-provider-check' } });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      },
      auth: authOf,
      observedClaude: () => claudeUsage.lastModel(),
      isBusy: (p) => agentService.isRunning(p) || workers.snapshot().workers.some((w) => w.provider === p && w.status === 'running'),
      confirm: (title, message, details) => (remoteCaller.getStore() ? Promise.resolve(false) : confirmNative(mainWindow, title, message, details, 'Atualizar')),
      autoUpdate: () => settings.getAll().providers.autoUpdate,
      orchestrator: () => settings.getAll().orchestrator,
      revalidate: async (p) => { await detector.refreshPathFromRegistry(); await doctor.run([p, `${p}-auth`]); },
      onEvent: (e) => {
        const name = AGENT_NAMES[e.provider];
        if (e.kind === 'update') {
          bus.event(`${name}: ${e.ok ? 'atualização concluída' : 'atualização falhou'}. ${e.message}`);
          notifier.notify('providers', e.ok ? `${name} atualizado` : `${name}: atualização falhou`, e.message.slice(0, 200), `provider-update:${e.provider}:${Date.now()}`);
          return;
        }
        const parts = [
          e.changes.added.length ? `novos modelos: ${e.changes.added.join(', ')}` : '',
          e.changes.deprecated.length ? `descontinuados: ${e.changes.deprecated.join(', ')}` : '',
          e.changes.removed.length ? `fora da lista oficial: ${e.changes.removed.join(', ')}` : '',
        ].filter(Boolean).join('; ');
        bus.event(`${name} — ${parts}. Nenhum modelo escolhido foi trocado; veja Configurações → Modelos e provedores.`);
        notifier.notify('providers', `${name}: catálogo de modelos mudou`, parts.slice(0, 200), `provider-catalog:${e.provider}:${parts}`);
      },
      audit: (action, target, metadata) => audit.record(action, target, metadata),
      emit: (snap) => send(IPC_EVENTS.models, snap),
      log,
    });
    providers = providerService;

    const openAllowed = async (url: string) => {
      const allowed = new Set<string>([...Object.values(DOC_URLS), ...INSTALL_CATALOG.map((e) => e.sourceUrl)]);
      if (!allowed.has(url)) return false;
      await openExternalUrl(url);
      return true;
    };

    // Acesso pela rede de casa (Fase 10): o roteador da IPC também atende os aparelhos pareados.
    let routerDispatch: ReturnType<typeof registerIpc> | null = null;
    const plainSecrets = !app.isPackaged && process.env['DEVFUSION_TEST_PLAIN_SECRETS'] === '1';
    const keychainMissing = 'O chaveiro do sistema não está disponível para guardar a chave da outra máquina.';
    const hub = new RemoteHub({
      userData,
      settings: () => settings.getAll(),
      dispatch: (channel, arg) => routerDispatch ? routerDispatch(channel, { isTrustedSender: true }, arg) : Promise.resolve({ ok: false, error: { code: 'INTERNAL', message: 'Iniciando' } }),
      handlers: () => handlers,
      workspaceName: () => { const p = workspace.currentPath(); return p ? basename(p) : null; },
      homeDir: app.getPath('home'),
      audit: (action, target, metadata) => audit.record(action, target, metadata),
      emitStatus: (st) => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(IPC_EVENTS.remote, st); },
      encrypt: (plain) => {
        if (plainSecrets) return `plain:${plain}`;
        if (!safeStorage.isEncryptionAvailable() || (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')) throw new Error(keychainMissing);
        return safeStorage.encryptString(plain).toString('base64');
      },
      decrypt: (enc) => {
        if (enc.startsWith('plain:')) { if (!plainSecrets) throw new Error(keychainMissing); return enc.slice(6); }
        return safeStorage.decryptString(Buffer.from(enc, 'base64'));
      },
      qr: async (text) => { try { return await QRCode.toDataURL(text, { errorCorrectionLevel: 'M', margin: 1, width: 280 }); } catch { return null; } },
      ...(!app.isPackaged && process.env['DEVFUSION_REMOTE_BIND'] ? { bindAddresses: () => process.env['DEVFUSION_REMOTE_BIND']!.split(',').map((a) => a.trim()).filter(Boolean) } : {}),
      log,
    });
    remoteHub = hub;

    const handlers: IpcHandlers = {
      [IPC.appGetInfo]: (): AppInfo => ({
        appVersion: app.getVersion(),
        platform: (['win32', 'darwin', 'linux'] as const).find((p) => p === process.platform) ?? 'other',
        arch: process.arch,
        versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node },
        database: { schemaVersion, sqliteVersion: sqlite },
      }),
      [IPC.settingsGetAll]: () => settings.getAll(),
      [IPC.settingsSet]: async ({ key, value }) => {
        if (key === 'aiMemory' && (value as Settings['aiMemory']).runAgents && !settings.getAll().aiMemory.runAgents) {
          const ok = await confirmNative(mainWindow, 'Integração com o ai-memory', 'Iniciar Claude Code e Codex pelo ai-memory?', [
            'As próximas sessões de agente serão abertas com `ai-memory run`, que guarda a memória do trabalho num servidor local e permite que um agente continue de onde o outro parou.',
            'Na primeira vez para cada agente, o ai-memory instala os hooks e o servidor MCP dele nas configurações do Claude Code e do Codex (comportamento do próprio ai-memory).',
            'Prompts e chamadas de ferramentas passam a ser capturados (sanitizados pelo ai-memory) e ficam no servidor configurado no ai-memory, normalmente o local.',
            'Você pode desligar a qualquer momento; sessões já abertas não mudam.',
          ], 'Ligar');
          if (!ok) return settings.getAll();
        }
        if (key === 'providers' && (value as Settings['providers']).autoUpdate && !settings.getAll().providers.autoUpdate) {
          const ok = await confirmNative(mainWindow, 'Atualização automática', 'Atualizar as CLIs dos provedores sozinho?', [
            'Quando uma versão nova do Claude Code ou do Codex for publicada, o DevFusion roda o comando oficial de atualização sem perguntar de novo (o Antigravity já se atualiza sozinho).',
            'Nunca durante uma sessão ou worker do provedor: a atualização espera eles terminarem.',
            'Login, configurações e histórico ficam com cada CLI. Depois, versão, login e modelos são conferidos de novo, e você recebe um aviso.',
          ], 'Ligar');
          if (!ok) return settings.getAll();
        }
        if (key === 'remoteAccess' && (value as Settings['remoteAccess']).enabled && !settings.getAll().remoteAccess.enabled) {
          const ok = await confirmNative(mainWindow, 'Acesso pela rede de casa', 'Ligar o acesso remoto ao DevFusion?', [
            `O DevFusion passa a atender na porta ${(value as Settings['remoteAccess']).port}, só em endereços da rede local (Wi-Fi ou cabo de casa). Conexões de fora da rede local são recusadas.`,
            'Só aparelhos que você parear entram: o celular vê os agentes, os workers, as tasks e o uso, e controla o limite; um computador pareado controla tudo, inclusive os terminais.',
            'A conexão é criptografada com um certificado gerado nesta máquina. No celular o navegador avisa uma vez que o certificado não é conhecido.',
            'O sistema pode perguntar se libera a porta no firewall. Desligue quando quiser; as conexões abertas caem na hora.',
          ], 'Ligar');
          if (!ok) return settings.getAll();
        }
        const budgetBefore = settings.getAll().weeklyBudget;
        const next = settings.set(key, value as never);
        if (key === 'weeklyBudget') {
          budget.settingsChanged(budgetBefore, usageService.report());
          if (next.weeklyBudget.enabled) void usageService.refresh().catch(() => undefined);
        }
        if (key === 'aiMemory') log.info('Integração ai-memory', { runAgents: next.aiMemory.runAgents });
        if (key === 'remoteAccess') { audit.record('remote.settings', null, { enabled: next.remoteAccess.enabled, port: next.remoteAccess.port }); void remoteHub?.sync(); }
        // Caminho de CLI alterado: revalida as ferramentas afetadas.
        if (key === 'cliPaths') void doctor.run(['git', 'claude', 'codex', 'antigravity']).then(() => providerService.sync());
        if (key === 'providers') audit.record('providers.settings', null, { autoUpdate: next.providers.autoUpdate });
        // Modelos escolhidos mudaram: recalcula os avisos (modelo removido ou descontinuado).
        if (key === 'orchestrator' || key === 'providers') send(IPC_EVENTS.models, providerService.snapshot());
        return next;
      },
      [IPC.doctorGetReport]: () => doctor.getReport(),
      [IPC.doctorRun]: (arg) => doctor.run(arg?.checks),
      [IPC.installerGetMethods]: ({ dependency }) => installer.methods(dependency),
      [IPC.installerGetState]: () => installer.getState(),
      [IPC.installerInstall]: ({ methodId }) => installer.install(methodId),
      [IPC.installerCancel]: () => installer.cancel(),
      [IPC.installerOpenSource]: async ({ methodId }) => {
        const entry = INSTALL_CATALOG.find((e) => e.id === methodId);
        return entry ? openAllowed(entry.sourceUrl) : false;
      },
      [IPC.docsOpen]: ({ docId }) => openAllowed(DOC_URLS[docId]),
      [IPC.workspaceGet]: async () => (workspace.currentPath() ? workspace.info() : null),
      [IPC.workspaceChoose]: async () => {
        const opts: Electron.OpenDialogOptions = { title: 'Escolher workspace', properties: ['openDirectory', 'createDirectory'] };
        const r = mainWindow ? await dialog.showOpenDialog(mainWindow, opts) : await dialog.showOpenDialog(opts);
        const chosen = r.filePaths[0];
        if (r.canceled || !chosen) return { ok: true, value: null };
        return openWorkspace(chosen);
      },
      [IPC.workspaceOpenRecent]: async ({ id }) => {
        const row = workspaceRepo.byId(id);
        if (!row) return { ok: false, reason: 'Workspace não encontrado no histórico.' };
        return openWorkspace(row.path);
      },
      [IPC.agentsList]: () => agentService.list(),
      [IPC.agentStart]: async ({ agent, kind, cols, rows, permission, worktreeId, orchestrator }) => {
        try {
          const limit = kind === 'agent' ? budget.blocked(agent) : null;
          if (limit) return { ok: false, reason: limit };
          let at: { path: string; id: string; name: string } | undefined;
          if (worktreeId) { const ws = requireWs(); const info = await worktrees.get(ws, worktreeId); if (!info.present || info.status === 'removed') throw new GitOpError('Este worktree não está disponível.'); at = { path: worktrees.activePath(ws, worktreeId), id: worktreeId, name: info.name }; }
          return { ok: true, value: await agentService.start(agent, kind, cols, rows, permission, at, orchestrator) };
        }
        catch (e) { return { ok: false, reason: (e as Error).message }; }
      },
      [IPC.agentInterrupt]: async ({ agent }) => { await agentService.adapter(agent).interrupt(); },
      [IPC.agentStop]: ({ agent }) => agentService.stop(agent),
      [IPC.agentsStopAll]: async () => { audit.record('agents.stop-all', null, {}); workers.stopAll(); return agentService.stopAll(); },
      [IPC.workersList]: () => workers.snapshot(),
      [IPC.workersStop]: ({ id }) => { audit.record('orchestrator.worker-stop', id, {}); return workers.stopWorker(id); },
      [IPC.budgetGet]: () => budget.state(),
      [IPC.budgetRestart]: async () => { audit.record('budget.restart', null, {}); const r = budget.restart(usageService.report()); void usageService.refresh().catch(() => undefined); return r; },
      [IPC.terminalWrite]: ({ agent, data }) => agentService.terminals.write(agent, data),
      [IPC.terminalResize]: ({ agent, cols, rows }) => agentService.terminals.resize(agent, cols, rows),
      [IPC.terminalAck]: ({ agent, bytes }) => agentService.terminals.ack(agent, bytes),
      [IPC.terminalReplay]: ({ agent }) => agentService.terminals.replay(agent),
      [IPC.chatList]: (arg) => bus.history(arg?.limit ?? 200),
      [IPC.chatSend]: ({ to, content }) => expectedAsync(() => bus.send({ kind: 'message', sender: 'user', to, content })),
      [IPC.chatForward]: ({ from, to, content }) => expectedAsync(() => bus.send({ kind: 'forward', sender: from, to, content })),
      [IPC.tasksList]: () => tasks.list(),
      [IPC.tasksCreate]: ({ worktree, ...input }) => expectedAsync(async () => {
        if (!worktree) return tasks.create(input);
        // Modo paralelo: confirma o worktree antes de criar a tarefa.
        const ws = requireWs();
        const name = slugify(input.title);
        const plan = await worktrees.previewCreate(ws, name, (await worktrees.status(ws.path)).branch ?? 'HEAD');
        if (!(await confirmWorktreeCreate(mainWindow, plan))) return null;
        const task = tasks.create(input);
        const wt = await worktrees.create(ws, plan, { name, agent: input.developer, taskId: task.id });
        await worktreesChanged();
        return tasks.attachWorktree(task.id, wt.id);
      }),
      [IPC.tasksPreview]: ({ taskId, action, notes }) => expectedAsync(() => tasks.preview(taskId, action, notes)),
      [IPC.tasksSend]: ({ taskId, action, content }) => expectedAsync(() => tasks.send(taskId, action, content)),
      [IPC.tasksDecide]: ({ taskId, decision, note }) => expected(() => tasks.decide(taskId, decision, note)),
      [IPC.usageGet]: () => usageService.report(),
      [IPC.usageRefresh]: () => usageService.refresh(),
      [IPC.gitStatus]: async ({ location }): Promise<RepoStatus> => {
        try { return await worktrees.status(locationPath(location)); }
        catch { return { isRepo: false, hasCommits: false, branch: null, headSha: null, branches: [], clean: true, files: [] }; }
      },
      [IPC.explorerList]: ({ location, rel }) => expectedAsync(async () => { const p = locationPath(location); return listDir(p, rel, (await worktrees.status(p)).files); }),
      [IPC.explorerDiff]: ({ location, rel }) => expectedAsync(() => worktrees.fileDiff(locationPath(location), rel, location.kind === 'worktree' ? worktrees.baseOf(requireWs(), location.id).baseSha : null)),
      [IPC.worktreesList]: async () => { const ws = wsRef(); return ws ? worktrees.list(ws) : []; },
      [IPC.worktreesCreate]: ({ name, baseRef, agent }) => expectedAsync(async () => {
        const ws = requireWs();
        const plan = await worktrees.previewCreate(ws, name, baseRef);
        if (!(await confirmWorktreeCreate(mainWindow, plan))) return null;
        const wt = await worktrees.create(ws, plan, { name, agent, taskId: null });
        await worktreesChanged();
        return wt;
      }),
      [IPC.worktreesFiles]: ({ id }) => expectedAsync(() => worktrees.files(requireWs(), id)),
      [IPC.worktreesCommit]: ({ id, message }) => expectedAsync(async () => { const sha = await worktrees.commit(requireWs(), id, message); send(IPC_EVENTS.worktreesChanged, {}); return sha; }),
      [IPC.worktreesCheckMerge]: ({ id }) => expectedAsync(() => worktrees.checkMerge(requireWs(), id)),
      [IPC.worktreesMerge]: ({ id }) => expectedAsync(async () => {
        const ws = requireWs();
        const check = await worktrees.checkMerge(ws, id);
        if (!check.canMerge) throw new GitOpError([...check.blockers, ...(check.conflicts.length ? [`Conflitos previstos em: ${check.conflicts.join(', ')}.`] : [])].join(' '));
        const info = await worktrees.get(ws, id);
        const ok = await confirmNative(mainWindow, 'Integrar worktree', `Integrar ${info.branch} em ${check.targetBranch}?`, [
          `${info.ahead} commit(s) serão integrados com merge --no-ff na raiz do workspace.`,
          'Nenhum conflito previsto (verificado com git merge-tree, sem alterar nada).',
          'Depois você pode desfazer com "Desfazer integração" (git revert, histórico preservado). Nada é enviado ao remoto.',
        ], 'Integrar');
        if (!ok) return null;
        const r = await worktrees.merge(ws, id);
        await worktreesChanged();
        return r;
      }),
      [IPC.worktreesRevert]: ({ id }) => expectedAsync(async () => {
        const ws = requireWs();
        const info = await worktrees.get(ws, id);
        const ok = await confirmNative(mainWindow, 'Desfazer integração', `Desfazer a integração de ${info.branch}?`, [
          `Cria um commit novo que reverte o merge ${info.mergedSha ?? ''} (git revert -m 1).`,
          'O histórico não é reescrito. Se houver conflito, a operação é abortada sem mudanças.',
        ], 'Desfazer integração');
        if (!ok) return null;
        const r = await worktrees.revert(ws, id);
        await worktreesChanged();
        return r;
      }),
      [IPC.worktreesRemove]: ({ id, deleteBranch }) => expectedAsync(async () => {
        const ws = requireWs();
        const impact = await worktrees.removalImpact(ws, id);
        const losses = [
          impact.uncommitted > 0 ? `${impact.uncommitted} arquivo(s) com alterações NÃO commitadas serão DESCARTADOS.` : 'Não há alterações não commitadas.',
          deleteBranch ? (impact.unmergedCommits > 0 ? `O branch ${impact.branch} será APAGADO com ${impact.unmergedCommits} commit(s) não integrados (perda definitiva).` : `O branch ${impact.branch} será apagado (já integrado).`) : `O branch ${impact.branch} será mantido.`,
        ];
        const ok = await confirmNative(mainWindow, 'Remover worktree', `Remover o worktree de ${impact.branch}?`, losses, 'Remover');
        if (!ok) return false;
        await worktrees.remove(ws, id, deleteBranch, true);
        await worktreesChanged();
        return true;
      }),
      [IPC.editorRead]: ({ location, rel }) => expectedAsync(() => readTextFile(locationPath(location), rel)),
      [IPC.editorWrite]: ({ location, rel, content, expectedMtimeMs, overwrite }) => expectedAsync(async () => {
        const r = await writeTextFile(locationPath(location), rel, content, expectedMtimeMs, overwrite);
        if (r.status === 'saved') audit.record('file.save', rel, { location: location.kind, overwrite });
        return r;
      }),
      [IPC.historyOverview]: () => { const ws = wsRef(); return ws ? history.overview(ws.id) : null; },
      [IPC.historySearch]: ({ query, limit }) => { const ws = wsRef(); return ws ? history.search(ws.id, query, limit) : []; },
      [IPC.historySessions]: () => { const ws = wsRef(); return ws ? history.sessions(ws.id) : []; },
      [IPC.historyExport]: () => expectedAsync(async () => {
        const ws = requireWs();
        const opts: Electron.SaveDialogOptions = { title: 'Exportar histórico', defaultPath: `devfusion-historico-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] };
        const r = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
        if (r.canceled || !r.filePath) return null;
        await writeFile(r.filePath, JSON.stringify(history.export(ws.id), null, 2), 'utf8');
        audit.record('history.export', ws.id, {});
        return detector.shortenHome(r.filePath);
      }),
      [IPC.historyDelete]: () => expectedAsync(async () => {
        const ws = requireWs();
        const o = history.overview(ws.id);
        const ok = await confirmNative(mainWindow, 'Apagar histórico', 'Apagar o histórico deste workspace?', [
          `Serão apagadas ${o.messages} mensagem(ns) do chat, as sessões encerradas e as tarefas já concluídas (aprovadas, rejeitadas ou canceladas).`,
          'Tarefas em andamento, worktrees, arquivos do projeto e o registro de auditoria são mantidos.',
          'Não é possível desfazer. Se quiser guardar uma cópia, use "Exportar" antes.',
        ], 'Apagar');
        if (!ok) return null;
        const counts = history.deleteWorkspaceHistory(ws.id);
        audit.record('history.delete', ws.id, counts);
        void chatReload();
        return counts;
      }),
      [IPC.diagnosticsExport]: () => expectedAsync(async () => {
        const opts: Electron.SaveDialogOptions = { title: 'Exportar diagnóstico', defaultPath: `devfusion-diagnostico-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'JSON', extensions: ['json'] }] };
        const r = mainWindow ? await dialog.showSaveDialog(mainWindow, opts) : await dialog.showSaveDialog(opts);
        if (r.canceled || !r.filePath) return null;
        const s = settings.getAll();
        const usageReport = usageService.report();
        const strip = (u: typeof usageReport.claude) => ({ status: u.status, plan: u.plan, windows: u.windows, updatedAt: u.updatedAt, note: u.note });
        const diag = {
          format: 'devfusion-diagnostics/1', createdAt: new Date().toISOString(),
          app: { version: app.getVersion(), electron: process.versions.electron, node: process.versions.node, chrome: process.versions.chrome, platform: process.platform, arch: process.arch, schemaVersion },
          settings: { ...s, cliPaths: Object.fromEntries(Object.entries(s.cliPaths).map(([k, v]) => [k, v ? detector.shortenHome(v) : null])), lastWorkspaceId: s.lastWorkspaceId ? '(definido)' : null },
          doctor: doctor.getReport().results.map((c) => ({ id: c.id, state: c.state, version: c.version, detail: c.detail })),
          agents: agentService.list().map((a) => ({ agent: a.agent, status: a.status, kind: a.kind, exitCode: a.exitCode, permission: a.permission, location: a.location.kind })),
          usage: { claude: strip(usageReport.claude), codex: strip(usageReport.codex), antigravity: strip(usageReport.antigravity) },
          log: tailLog(300),
        };
        await writeFile(r.filePath, JSON.stringify(diag, null, 2), 'utf8');
        audit.record('diagnostics.export', null, {});
        return detector.shortenHome(r.filePath);
      }),
      [IPC.updatesGet]: () => updates.get(),
      [IPC.updatesCheck]: async () => {
        const s = await updates.check();
        log.info('Verificação de atualização', { state: s.state, latest: s.latest?.version ?? null });
        return s;
      },
      [IPC.updatesOpenRelease]: async () => {
        const url = updates.availableUrl();
        if (!url) return false;
        await openExternalUrl(url);
        return true;
      },
      [IPC.logsOpenFolder]: async () => (await openLocalPath(logDir)) === '',
      [IPC.dashboardGet]: () => {
        const ws = wsRef();
        const tasksByStatus: Record<string, number> = {};
        if (ws) for (const r of db!.prepare('SELECT status, COUNT(*) AS n FROM tasks WHERE workspace_id = ? GROUP BY status').all(ws.id) as Array<{ status: string; n: number }>) tasksByStatus[r.status] = r.n;
        return {
          recent: workspaceRepo.recent(8).map((w) => ({ id: w.id, name: w.name, displayPath: detector.shortenHome(w.path), lastOpenedAt: w.last_opened_at ?? null, available: existsSync(w.path) })),
          tasksByStatus,
          worktreesActive: ws ? (db!.prepare("SELECT COUNT(*) AS n FROM worktrees WHERE workspace_id = ? AND status = 'active'").get(ws.id) as { n: number }).n : 0,
          history: ws ? history.overview(ws.id) : null,
        };
      },
      [IPC.worktreesOpenFolder]: ({ id }) => expectedAsync(async () => {
        const err = await openLocalPath(worktrees.activePath(requireWs(), id));
        if (err) throw new GitOpError(err);
        return true;
      }),
      [IPC.modelsGet]: () => providerService.snapshot(),
      [IPC.modelsSync]: (arg) => providerService.sync(arg?.provider),
      [IPC.providersUpdate]: ({ provider }) => providerService.update(provider),
      [IPC.providersUpdateAll]: () => providerService.updateAll(),
      [IPC.remoteStatus]: () => hub.status(),
      [IPC.remotePairStart]: ({ profile }) => hub.pairStart(profile),
      [IPC.remotePairCancel]: () => hub.pairCancel(),
      [IPC.remoteRevoke]: ({ id }) => { hub.server.revoke(id); return hub.status(); },
      [IPC.remoteDisconnectAll]: () => { hub.server.disconnectAll(); return hub.status(); },
      [IPC.remoteConnect]: async ({ address, port, code }) => {
        const r = await hub.connect(address, port, code);
        audit.record('remote.connect-to', r.ok ? r.value.name : address, { ok: r.ok });
        return r;
      },
      [IPC.remoteOpen]: ({ id }) => openRemoteWindow(id),
      [IPC.remoteForget]: ({ id }) => {
        for (const r of remoteWindows.values()) if (r.serverId === id && !r.window.isDestroyed()) r.window.close();
        hub.client.forget(id);
        audit.record('remote.forget', id, {});
        return hub.status();
      },
    };
    const dispatch = registerIpc(handlers, () => mainWindow, log, (sender) => remoteWindows.get(sender.id) ?? null);

    /** Abre (ou foca) a janela que controla outra máquina pareada. */
    async function openRemoteWindow(id: string): Promise<{ ok: true; value: boolean } | { ok: false; reason: string }> {
      const known = hub.client.get(id);
      if (!known) return { ok: false, reason: 'Máquina não encontrada. Pareie de novo.' };
      for (const r of remoteWindows.values()) if (r.serverId === id && !r.window.isDestroyed()) { r.window.focus(); return { ok: true, value: true }; }
      let win: BrowserWindow | null = null;
      const alive = () => (win && !win.isDestroyed() ? win : null);
      let remoteSession: Awaited<ReturnType<typeof hub.openSession>>;
      try {
        remoteSession = await hub.openSession(id, {
          onEvent: (event, payload) => { const w = alive(); if (w && hub.isEventName(event)) w.webContents.send(event, payload); },
          onConfirm: async (q) => confirmNative(alive(), `${known.name} (remoto): ${q.title}`, q.message, [...q.details, `Esta ação acontece em ${known.name}.`], q.okLabel),
          onLost: (reason) => {
            const w = alive();
            if (!w) return;
            void dialog.showMessageBox(w, { type: 'warning', title: 'DevFusion', message: `Conexão com ${known.name} perdida`, detail: reason, buttons: ['Fechar'], noLink: true }).then(() => alive()?.close());
          },
          onReconnected: () => alive()?.webContents.reload(),
        });
      } catch (e) {
        return { ok: false, reason: (e as Error).message };
      }
      win = createAppWindow({ remote: known.name });
      const wcId = win.webContents.id;
      remoteWindows.set(wcId, { window: win, forward: remoteSession.call, serverId: id });
      win.on('closed', () => { remoteWindows.delete(wcId); remoteSession.close(); });
      log.info('Acesso remoto: controlando outra máquina', { machine: known.name });
      return { ok: true, value: true };
    }

    // Mantém o computador acordado enquanto há agentes trabalhando (opção do acesso remoto).
    let awakeId: number | null = null;
    setInterval(() => {
      const r = settings.getAll().remoteAccess;
      const want = r.enabled && r.keepAwake && (agentService.list().some((a) => a.status === 'running') || workers.hasRunning());
      if (want && awakeId === null) awakeId = powerSaveBlocker.start('prevent-app-suspension');
      else if (!want && awakeId !== null) { powerSaveBlocker.stop(awakeId); awakeId = null; }
    }, 15_000).unref();
    void hub.sync();

    routerDispatch = dispatch;
    mainWindow = createAppWindow();
    mainWindow.on('closed', () => { mainWindow = null; });
    // Recuperação: renderer caiu → registra e recarrega; terminais se reanexam pelo buffer.
    mainWindow.webContents.on('render-process-gone', (_e, details) => {
      log.error('Renderer encerrado inesperadamente', { reason: details.reason, exitCode: details.exitCode });
      // Não filtra por `reason`: no Linux (zigoto do Chromium) uma queda forçada pode chegar como
      // 'clean-exit'. Basta a janela continuar aberta e o app não estar saindo.
      if (appQuitting || !mainWindow || mainWindow.isDestroyed()) return;
      const now = Date.now();
      rendererCrashes.push(now);
      while (rendererCrashes.length && now - rendererCrashes[0]! > 60_000) rendererCrashes.shift();
      if (rendererCrashes.length > 3) { log.error('Renderer caiu repetidamente; recarga automática suspensa'); return; }
      agentService.terminals.resetFlowControl();
      setTimeout(() => { if (!appQuitting && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.reload(); }, 500);
    });
    mainWindow.webContents.on('did-finish-load', () => agentService.terminals.resetFlowControl());
    mainWindow.on('unresponsive', () => log.warn('Janela sem resposta'));
    // Erros do renderer vão para o log do main (sanitizados), úteis para relatos da beta.
    mainWindow.webContents.on('console-message', (event) => {
      const e = event as unknown as { level?: string | number; message?: string };
      if (e.level === 'error' || e.level === 3) log.warn('Erro no renderer', String(e.message ?? '').slice(0, 500));
    });

    usageService.start();
    // Primeira verificação 15 s após abrir; depois no máximo uma vez por dia (se ligada).
    const autoCheck = () => { void updates.maybeCheck()?.then((s) => log.info('Verificação de atualização', { state: s.state, latest: s.latest?.version ?? null })); };
    setTimeout(autoCheck, 15_000).unref();
    setInterval(autoCheck, 6 * 60 * 60 * 1000).unref();

    // System Doctor em toda inicialização, sem bloquear a janela; depois, o catálogo de modelos.
    void doctor.run().then((r) => { log.info('Diagnóstico concluído', { mode: r.summary.mode, ready: r.summary.readyAgents }); return providerService.sync(); });
    // Catálogo a cada 6 h; atualizações pendentes rodam quando o provedor fica livre.
    setInterval(() => void providerService.sync(), 6 * 60 * 60 * 1000).unref();
    setInterval(() => void providerService.tick(), 30_000).unref();
  }).catch((e: unknown) => {
    log.error('Falha na inicialização', e);
    app.exit(1);
  });

  app.on('window-all-closed', () => app.quit());
  // Nenhum processo de agente pode sobreviver ao app (sem órfãos).
  app.on('before-quit', (event) => {
    appQuitting = true;
    if (quitting || !agents || (!agents.list().some((a) => a.status === 'running') && !workerMonitor?.hasRunning())) return;
    event.preventDefault();
    quitting = true;
    workerMonitor?.stopAll();
    void Promise.allSettled([agents.stopAll(), remoteHub?.stop()]).finally(() => app.quit());
  });
  app.on('will-quit', () => { void remoteHub?.stop(); usage?.stop(); workerMonitor?.dispose(); workerBroker?.end(); try { db?.close(); } catch { /* já fechado */ } });
}

/** Confirmação final da instalação em diálogo nativo do main (não pode ser forjada pelo renderer). */
/** Confirmação genérica em diálogo nativo do main (não pode ser forjada pelo renderer). */
async function confirmNative(win: BrowserWindow | null, title: string, message: string, details: string[], okLabel: string): Promise<boolean> {
  // Chamada vinda de outra máquina: a confirmação aparece lá, onde a pessoa está (celular nunca confirma).
  const caller = remoteCaller.getStore();
  if (caller) return caller.profile === 'computador' ? caller.confirm(title, message, details, okLabel) : false;
  const opts: Electron.MessageBoxOptions = { type: 'question', title, message, detail: details.join('\n\n'), buttons: ['Cancelar', okLabel], defaultId: 0, cancelId: 0, noLink: true };
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return response === 1;
}

function confirmWorktreeCreate(win: BrowserWindow | null, plan: import('@shared/git').WorktreeCreatePreview): Promise<boolean> {
  return confirmNative(win, 'Criar worktree', `Criar o branch ${plan.branch} num worktree?`, [
    `Base: ${plan.baseRef} (${plan.baseSha.slice(0, 10)}).`,
    `Pasta: ${plan.displayPath} (fora do projeto, gerenciada pelo DevFusion).`,
    plan.rootUncommitted > 0 ? `ATENÇÃO: a raiz tem ${plan.rootUncommitted} arquivo(s) com alterações não commitadas; elas NÃO vão para o worktree.` : 'A raiz está limpa.',
    `Comando: ${plan.commands.join(' ; ')}`,
    'Worktree reduz colisões entre agentes, mas não é sandbox de segurança.',
  ], 'Criar');
}

/** "Login seguro com 2FA" → "login-seguro-com-2fa" (limite de 30). */
function slugify(title: string): string {
  const s = title.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30).replace(/-+$/g, '');
  return s.length >= 2 ? s : 'tarefa';
}

async function confirmInstall(win: BrowserWindow | null, method: InstallMethod): Promise<boolean> {
  if (remoteCaller.getStore()) return false; // instalar só sentado na máquina
  const detail = [
    `Comando: ${method.commandDisplay ?? '—'}`,
    `Origem oficial: ${method.sourceUrl}`,
    `Permissões: ${method.permissions}`,
    `Versão: ${method.versionNote}`,
    ...method.notes.map((n) => `• ${n}`),
  ].join('\n\n');
  const opts: Electron.MessageBoxOptions = {
    type: 'question',
    title: 'Confirmar instalação',
    message: `Instalar ${method.dependency} via ${method.title}?`,
    detail,
    buttons: ['Cancelar', 'Instalar'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  const { response } = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
  return response === 1;
}

/** Janela do app. Com `remote`, é a janela que controla outra máquina (o renderer mostra a faixa). */
function createAppWindow(query?: { remote: string }): BrowserWindow {
  const win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: query ? `DevFusion — ${query.remote} (remoto)` : 'DevFusion',
    backgroundColor: '#0f1115',
    webPreferences: secureWebPreferences(join(__dirname, '../preload/index.js')),
  });
  hardenWindow(win, log);
  win.once('ready-to-show', () => win.show());
  const entry = rendererEntry();
  if (entry.kind === 'url') void win.loadURL(query ? `${entry.url}${entry.url.includes('?') ? '&' : '?'}${new URLSearchParams(query)}` : entry.url);
  else void win.loadFile(entry.file, query ? { query } : undefined);
  // O título da página não substitui o da janela remota.
  if (query) win.on('page-title-updated', (e) => e.preventDefault());
  return win;
}
