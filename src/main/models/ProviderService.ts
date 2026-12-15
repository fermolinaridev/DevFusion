import { realpathSync } from 'node:fs';
import { AGENT_NAMES, ORCH_AGENTS, type OrchAgentId } from '@shared/agentIds';
import { isNewerVersion, modelWarnings, type ModelsSnapshot, type ProviderState, type SyncState, type UpdateRunState } from '@shared/models';
import { registerAgyEfforts, registerModelLabels, type Effort, type OrchestratorSettings } from '@shared/orchestrator';
import type { ModelCatalogRepository, MergeResult } from '../database/repositories/ModelCatalogRepository';
import type { CommandRunner, RunResult } from '../system/ProcessRunner';
import { parseVersion } from '../system/version';
import {
  CLAUDE_DOCS_CHECKED, DiscoveryFormatError, NPM_PACKAGES, claudeDocModels, observedClaudeModel, parseAgyModels, parseCodexModels, parseDistTags, type Discovery,
} from './discovery';

export type FetchJson = (url: string, signal: AbortSignal) => Promise<unknown>;
type Auth = ProviderState['auth'];

export interface ProviderServiceDeps {
  repo: ModelCatalogRepository;
  run: CommandRunner;
  /** Executável da CLI do provedor (caminho configurado ou detectado), ou null. */
  locate: (provider: OrchAgentId) => string | null;
  /** npm e brew, para atualizar instalações feitas por eles. */
  locateTool: (tool: 'npm' | 'brew') => string | null;
  env: () => NodeJS.ProcessEnv;
  fetchJson: FetchJson;
  /** Consultar o registro npm (mesma preferência do aviso de versão do app). */
  networkEnabled: () => boolean;
  auth: (provider: OrchAgentId) => Auth;
  /** Último modelo do Claude visto na statusline oficial. */
  observedClaude: () => { id: string; label: string | null } | null;
  /** Há sessão ou worker deste provedor rodando? Se houver, a atualização espera. */
  isBusy: (provider: OrchAgentId) => boolean;
  /** Confirmação nativa no main (não pode ser forjada pelo renderer). */
  confirm: (title: string, message: string, details: string[]) => Promise<boolean>;
  autoUpdate: () => boolean;
  orchestrator: () => OrchestratorSettings;
  /** Revalida versão e login no System Doctor depois de atualizar. */
  revalidate: (provider: OrchAgentId) => Promise<void>;
  /** Mudanças no catálogo (novos, removidos, descontinuados) e fim de atualização: chat e notificação. */
  onEvent: (e: ProviderEvent) => void;
  audit: (action: string, target: string | null, metadata: Record<string, unknown>) => void;
  emit: (s: ModelsSnapshot) => void;
  log: { info: (m: string, d?: unknown) => void; warn: (m: string, d?: unknown) => void };
  registry?: string;
  realpath?: (p: string) => string;
  platform?: NodeJS.Platform;
  timeoutMs?: number;
  updateTimeoutMs?: number;
  retryDelayMs?: number;
  now?: () => Date;
}

export type ProviderEvent =
  | { kind: 'catalog'; provider: OrchAgentId; changes: MergeResult }
  | { kind: 'update'; provider: OrchAgentId; ok: boolean; message: string };

const DEFAULT_REGISTRY = 'https://registry.npmjs.org';
const STATE_SOURCE: Record<OrchAgentId, string> = {
  claude: `documentação oficial (${CLAUDE_DOCS_CHECKED}) + statusline das suas sessões`,
  codex: 'codex debug models',
  antigravity: 'agy models',
};

/** Comando oficial de atualização para a instalação encontrada. */
export interface UpdateCommand { file: string; args: string[]; display: string; via: string }

export function updateCommand(provider: OrchAgentId, exe: string, d: { locateTool: ProviderServiceDeps['locateTool']; realpath: (p: string) => string }): UpdateCommand | null {
  const show = (file: string, args: string[], via: string): UpdateCommand => ({ file, args, display: [file.split(/[\\/]/).pop()!.replace(/\.(cmd|exe)$/i, ''), ...args].join(' '), via });
  if (provider === 'claude') return show(exe, ['update'], 'claude update (resolve sozinho instalações por npm, Homebrew ou WinGet, conforme a documentação)');
  if (provider === 'antigravity') return show(exe, ['update'], 'agy update');
  let real = exe;
  try { real = d.realpath(exe); } catch { /* mantém o caminho */ }
  if (/node_modules[\\/]@openai[\\/]codex/i.test(real)) {
    const npm = d.locateTool('npm');
    return npm ? show(npm, ['install', '-g', '@openai/codex@latest'], 'npm (instalação global do pacote oficial)') : null;
  }
  if (/[\\/]Caskroom[\\/]codex[\\/]/i.test(real)) {
    const brew = d.locateTool('brew');
    return brew ? show(brew, ['upgrade', '--cask', 'codex'], 'Homebrew') : null;
  }
  return show(exe, ['update'], 'codex update');
}

/**
 * Descoberta de modelos, versões e atualização dos provedores. Só usa comandos oficiais das CLIs e a API
 * pública do registro npm; nada lê credenciais. Nunca troca o modelo escolhido: só informa.
 */
export class ProviderService {
  private readonly syncing = new Map<OrchAgentId, Promise<void>>();
  private readonly updates = new Map<OrchAgentId, ProviderState['update']>();
  private readonly installed = new Map<OrchAgentId, boolean>();
  /** Atualizações já autorizadas esperando o provedor ficar livre. */
  private readonly pending = new Map<OrchAgentId, { auto: boolean }>();
  private readonly running = new Set<OrchAgentId>();
  /** Versão publicada para a qual a atualização automática já tentou (uma vez só, mesmo se falhar). */
  private readonly autoTried = new Map<OrchAgentId, string>();

  constructor(private readonly d: ProviderServiceDeps) {
    for (const p of ORCH_AGENTS) this.updates.set(p, { state: 'idle', message: null, command: null, at: null });
    this.publishRegistries();
  }

  snapshot(): ModelsSnapshot {
    const providers = Object.fromEntries(ORCH_AGENTS.map((p) => [p, this.state(p)])) as Record<OrchAgentId, ProviderState>;
    return { providers, autoUpdate: this.d.autoUpdate(), warnings: modelWarnings(this.d.orchestrator(), providers) };
  }

  /** Sincroniza um provedor (ou todos). Chamadas simultâneas para o mesmo provedor se juntam. */
  async sync(provider?: OrchAgentId): Promise<ModelsSnapshot> {
    await Promise.all((provider ? [provider] : ORCH_AGENTS).map((p) => this.syncOne(p)));
    return this.snapshot();
  }

  private syncOne(p: OrchAgentId): Promise<void> {
    const cur = this.syncing.get(p);
    if (cur) return cur;
    const job = this.doSync(p).catch((e) => {
      this.d.log.warn('Sincronização de modelos falhou', { provider: p, error: (e as Error).message });
      this.d.repo.setSync(p, { state: 'error', message: 'Falha interna na sincronização.', last_attempt_at: this.now().toISOString() }, this.now());
    }).finally(() => { this.syncing.delete(p); this.emit(); });
    this.syncing.set(p, job);
    return job;
  }

  private async doSync(p: OrchAgentId): Promise<void> {
    const at = this.now();
    this.d.repo.setSync(p, { state: 'syncing', last_attempt_at: at.toISOString() }, at);
    this.emit();
    const exe = this.d.locate(p);
    this.installed.set(p, Boolean(exe));
    const installedVersion = exe ? await this.version(exe) : null;
    const [found, latest] = await Promise.all([this.discover(p, exe), this.latest(p)]);
    let state: SyncState = found.state;
    let message = found.message;
    if (found.discovery) {
      const changes = this.d.repo.merge(p, found.discovery, at);
      if (changes.added.length || changes.removed.length || changes.deprecated.length) {
        this.d.log.info('Catálogo de modelos mudou', { provider: p, ...changes });
        this.d.onEvent({ kind: 'catalog', provider: p, changes });
      }
    }
    // Claude: os IDs observados entram sem tornar a lista "completa".
    if (p === 'claude') {
      const seen = this.d.observedClaude();
      const obs = seen ? observedClaudeModel(seen.id, seen.label) : null;
      if (obs) this.d.repo.merge('claude', { models: [obs], source: 'observed', complete: false, note: null }, at);
    }
    if (!exe && state === 'ok' && p !== 'claude') { state = 'unavailable'; message = `${AGENT_NAMES[p]} não encontrado.`; }
    const prev = this.d.repo.sync(p);
    this.d.repo.setSync(p, {
      state, message,
      last_ok_at: state === 'ok' ? at.toISOString() : prev?.last_ok_at ?? null,
      installed_version: installedVersion,
      latest_version: latest.version ?? (latest.keepPrevious ? prev?.latest_version ?? null : null),
      latest_source: latest.source,
    }, at);
    this.publishRegistries();
    this.d.log.info('Modelos sincronizados', { provider: p, state, installedVersion, latest: latest.version });
    // Atualização automática (opcional, desligada por padrão): só com versão nova conhecida.
    const st = this.state(p);
    if (this.d.autoUpdate() && st.updateAvailable && st.latestVersion && this.autoTried.get(p) !== st.latestVersion && !this.running.has(p) && !this.pending.has(p)) {
      this.autoTried.set(p, st.latestVersion);
      void this.update(p, { auto: true });
    }
  }

  private async discover(p: OrchAgentId, exe: string | null): Promise<{ discovery: Discovery | null; state: SyncState; message: string | null }> {
    if (p === 'claude') return { discovery: { models: claudeDocModels(), source: 'docs', complete: true, note: null }, state: 'ok', message: exe ? null : 'Claude Code não encontrado; lista da documentação oficial.' };
    if (!exe) return { discovery: null, state: 'unavailable', message: `${AGENT_NAMES[p]} não encontrado.` };
    if (p === 'codex') {
      const r = await this.runRetry(exe, ['debug', 'models']);
      if (r.exitCode === 0) {
        try { return { discovery: { models: parseCodexModels(r.stdout), source: 'cli', complete: true, note: null }, state: 'ok', message: null }; }
        catch (e) { return { discovery: null, state: 'error', message: (e as Error).message }; }
      }
      // Sem rede: o catálogo embutido na própria CLI (`--bundled`), sem marcar nada como removido.
      const b = await this.runRetry(exe, ['debug', 'models', '--bundled'], 0);
      if (b.exitCode === 0) {
        try { return { discovery: { models: parseCodexModels(b.stdout), source: 'cli', complete: false, note: null }, state: 'offline', message: 'Sem acesso ao catálogo online; usando o catálogo embutido na CLI.' }; }
        catch { /* cai no erro abaixo */ }
      }
      return { discovery: null, state: 'offline', message: failure(r, 'codex debug models') };
    }
    const r = await this.runRetry(exe, ['models']);
    if (r.exitCode !== 0) return { discovery: null, state: this.d.auth(p) === 'missing' ? 'error' : 'offline', message: this.d.auth(p) === 'missing' ? 'Faça login no Antigravity para listar os modelos da sua conta.' : failure(r, 'agy models') };
    try { return { discovery: { models: parseAgyModels(r.stdout), source: 'cli', complete: true, note: null }, state: 'ok', message: null }; }
    catch (e) { return { discovery: null, state: 'error', message: e instanceof DiscoveryFormatError ? e.message : 'Saída inesperada de "agy models".' }; }
  }

  /** Última versão publicada. Só Claude e Codex têm fonte documentada (pacote oficial no npm). */
  private async latest(p: OrchAgentId): Promise<{ version: string | null; source: string | null; keepPrevious: boolean }> {
    if (p === 'antigravity') return { version: null, source: null, keepPrevious: false };
    const pkg = NPM_PACKAGES[p];
    if (!this.d.networkEnabled()) return { version: null, source: `npm (${pkg}) · consulta desligada`, keepPrevious: true };
    const url = `${this.d.registry ?? DEFAULT_REGISTRY}/-/package/${pkg.replace('/', '%2F')}/dist-tags`;
    for (let attempt = 0; attempt < 2; attempt++) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.d.timeoutMs ?? 10_000);
      try {
        const v = parseDistTags(await this.d.fetchJson(url, ctrl.signal));
        if (v) return { version: v, source: `npm (${pkg})`, keepPrevious: false };
        break;
      } catch { if (attempt === 0) await sleep(this.d.retryDelayMs ?? 2000); }
      finally { clearTimeout(timer); }
    }
    return { version: null, source: `npm (${pkg}) · indisponível agora`, keepPrevious: true };
  }

  /** Atualiza um provedor pelo comando oficial. Sem `auto`, pede confirmação nativa antes. */
  async update(p: OrchAgentId, opts: { auto?: boolean; confirmed?: boolean } = {}): Promise<ModelsSnapshot> {
    if (this.running.has(p)) return this.snapshot();
    const exe = this.d.locate(p);
    if (!exe) { this.setUpdate(p, 'failed', `${AGENT_NAMES[p]} não encontrado. Instale pelo System Doctor.`, null); return this.snapshot(); }
    const cmd = updateCommand(p, exe, { locateTool: this.d.locateTool, realpath: this.d.realpath ?? realpathSync });
    if (!cmd) { this.setUpdate(p, 'failed', 'O gerenciador de pacotes desta instalação não foi encontrado. Atualize pelo seu terminal.', null); return this.snapshot(); }
    if (!opts.auto && !opts.confirmed) {
      this.setUpdate(p, 'awaiting-consent', null, cmd.display);
      const ok = await this.d.confirm(`Atualizar ${AGENT_NAMES[p]}`, `Atualizar ${AGENT_NAMES[p]} agora?`, updateDetails(p, cmd, this.state(p)));
      if (!ok) { this.d.audit('provider.update.declined', p, {}); this.setUpdate(p, 'declined', 'Atualização não autorizada. Nada foi executado.', cmd.display); return this.snapshot(); }
    }
    this.d.audit('provider.update.requested', p, { command: cmd.display, auto: Boolean(opts.auto) });
    if (this.d.isBusy(p)) {
      this.pending.set(p, { auto: Boolean(opts.auto) });
      this.setUpdate(p, 'pending', `Espera as sessões e os workers do ${AGENT_NAMES[p]} terminarem. Nada é interrompido.`, cmd.display);
      return this.snapshot();
    }
    await this.execute(p, cmd, Boolean(opts.auto));
    return this.snapshot();
  }

  /** Atualiza todos os provedores instalados com uma confirmação só. */
  async updateAll(): Promise<ModelsSnapshot> {
    const plan = ORCH_AGENTS.flatMap((p) => {
      const exe = this.d.locate(p);
      const cmd = exe ? updateCommand(p, exe, { locateTool: this.d.locateTool, realpath: this.d.realpath ?? realpathSync }) : null;
      return cmd && !this.running.has(p) ? [{ p, cmd }] : [];
    });
    if (!plan.length) return this.snapshot();
    const ok = await this.d.confirm('Atualizar todos', `Atualizar ${plan.map((x) => AGENT_NAMES[x.p]).join(', ')}?`, [
      ...plan.map((x) => `${AGENT_NAMES[x.p]}: ${x.cmd.display}`),
      'Um de cada vez. Provedor com sessão ou worker rodando fica para quando terminar; nada é interrompido.',
      'Login, configurações e histórico ficam com cada CLI e não são tocados. Depois, versão, login e modelos são conferidos de novo.',
    ]);
    if (!ok) { this.d.audit('provider.update.declined', 'all', {}); for (const x of plan) this.setUpdate(x.p, 'declined', 'Atualização não autorizada. Nada foi executado.', x.cmd.display); return this.snapshot(); }
    for (const x of plan) await this.update(x.p, { confirmed: true });
    return this.snapshot();
  }

  /** Chamado periodicamente: roda as atualizações pendentes cujo provedor ficou livre. */
  async tick(): Promise<void> {
    for (const [p, o] of [...this.pending]) {
      if (this.d.isBusy(p) || this.running.has(p)) continue;
      this.pending.delete(p);
      const exe = this.d.locate(p);
      const cmd = exe ? updateCommand(p, exe, { locateTool: this.d.locateTool, realpath: this.d.realpath ?? realpathSync }) : null;
      if (cmd) await this.execute(p, cmd, o.auto);
    }
  }

  hasPending(p: OrchAgentId): boolean { return this.pending.has(p) || this.running.has(p); }

  private async execute(p: OrchAgentId, cmd: UpdateCommand, auto: boolean): Promise<void> {
    this.running.add(p);
    const before = this.d.repo.sync(p)?.installed_version ?? null;
    this.setUpdate(p, 'running', `Rodando ${cmd.display}…`, cmd.display);
    this.d.audit('provider.update.started', p, { command: cmd.display, auto });
    let r: RunResult;
    try { r = await this.d.run(cmd.file, cmd.args, { env: this.d.env(), timeoutMs: this.d.updateTimeoutMs ?? 10 * 60_000 }); }
    finally { this.running.delete(p); }
    const exe = this.d.locate(p);
    const after = exe ? await this.version(exe) : null;
    const ok = r.exitCode === 0;
    // Validação depois da atualização: versão, login (System Doctor) e modelos.
    try { await this.d.revalidate(p); } catch (e) { this.d.log.warn('Revalidação após atualizar falhou', { provider: p, error: (e as Error).message }); }
    this.d.repo.setSync(p, { installed_version: after }, this.now());
    const auth = this.d.auth(p);
    const authText = auth === 'ok' ? 'login conferido' : auth === 'missing' ? 'login não encontrado: entre de novo pelo painel do agente' : 'login não verificado';
    const msg = !ok
      ? (r.timedOut ? 'Tempo limite atingido; a atualização foi interrompida.' : `O comando terminou com código ${r.exitCode ?? '—'}${r.permissionDenied ? ' (permissão negada)' : ''}. ${tail(r)}`.trim())
      : before && after && before !== after ? `Atualizado de ${before} para ${after}; ${authText}.` : `${after ? `Versão ${after}` : 'Concluído'}; ${authText}.`;
    this.setUpdate(p, ok ? 'succeeded' : 'failed', msg, cmd.display);
    this.d.audit('provider.update.finished', p, { ok, exitCode: r.exitCode, before, after, auto });
    this.d.log.info('Atualização de provedor', { provider: p, ok, exitCode: r.exitCode, before, after, auto });
    this.d.onEvent({ kind: 'update', provider: p, ok, message: msg });
    await this.syncOne(p);
  }

  private state(p: OrchAgentId): ProviderState {
    const s = this.d.repo.sync(p);
    const models = this.d.repo.list(p, this.now());
    const installedVersion = s?.installed_version ?? null;
    const latestVersion = s?.latest_version ?? null;
    return {
      provider: p,
      installed: this.installed.get(p) ?? Boolean(installedVersion),
      installedVersion, latestVersion, latestSource: s?.latest_source ?? (p === 'antigravity' ? null : `npm (${NPM_PACKAGES[p]})`),
      updateAvailable: Boolean(latestVersion && installedVersion && isNewerVersion(latestVersion, installedVersion)),
      auth: this.d.auth(p),
      sync: { state: this.syncing.has(p) ? 'syncing' : s?.state ?? 'never', at: s?.last_attempt_at ?? null, lastOkAt: s?.last_ok_at ?? null, message: s?.message ?? null, source: STATE_SOURCE[p] },
      update: this.updates.get(p)!,
      models,
    };
  }

  private setUpdate(p: OrchAgentId, state: UpdateRunState, message: string | null, command: string | null): void {
    this.updates.set(p, { state, message, command, at: this.now().toISOString() });
    this.emit();
  }

  private publishRegistries(): void {
    const efforts: Record<string, Effort[]> = {};
    const labels: Record<string, string> = {};
    for (const p of ORCH_AGENTS) for (const m of this.d.repo.list(p, this.now())) {
      if (m.label !== m.id) labels[m.id] = m.label;
      if (p === 'antigravity' && m.efforts && m.status !== 'removed') efforts[m.id] = m.efforts;
    }
    registerAgyEfforts(efforts);
    registerModelLabels(labels);
  }

  private async version(exe: string): Promise<string | null> {
    const r = await this.d.run(exe, ['--version'], { env: this.d.env(), timeoutMs: this.d.timeoutMs ?? 15_000 });
    const v = r.exitCode === 0 ? parseVersion(r.stdout) : null;
    return v ? `${v.major}.${v.minor}.${v.patch}` : null;
  }

  /** Uma nova tentativa depois de falha que não seja "não encontrado". */
  private async runRetry(exe: string, args: string[], retries = 1): Promise<RunResult> {
    let r = await this.d.run(exe, args, { env: this.d.env(), timeoutMs: this.d.timeoutMs ?? 20_000, maxOutputBytes: 2 * 1024 * 1024 });
    for (let i = 0; i < retries && r.exitCode !== 0 && !r.notFound && !r.permissionDenied; i++) {
      await sleep(this.d.retryDelayMs ?? 2000);
      r = await this.d.run(exe, args, { env: this.d.env(), timeoutMs: this.d.timeoutMs ?? 20_000, maxOutputBytes: 2 * 1024 * 1024 });
    }
    return r;
  }

  private emit(): void { this.d.emit(this.snapshot()); }
  private now(): Date { return this.d.now?.() ?? new Date(); }
}

function updateDetails(p: OrchAgentId, cmd: UpdateCommand, s: ProviderState): string[] {
  return [
    `Comando: ${cmd.display}`,
    `Método: ${cmd.via}.`,
    `Versão instalada: ${s.installedVersion ?? 'desconhecida'}${s.latestVersion ? ` · publicada: ${s.latestVersion}` : ''}.`,
    `Se houver sessão ou worker do ${AGENT_NAMES[p]} rodando, a atualização espera eles terminarem; nada é interrompido.`,
    'Login, configurações e histórico ficam com a própria CLI e não são tocados. Depois, versão, login e modelos são conferidos de novo.',
  ];
}

function failure(r: RunResult, cmd: string): string {
  if (r.timedOut) return `Tempo esgotado em "${cmd}".`;
  if (r.notFound) return `"${cmd}": executável não encontrado.`;
  return `"${cmd}" terminou com código ${r.exitCode ?? '—'}. ${tail(r)}`.trim();
}
const tail = (r: RunResult) => (r.stderr || r.stdout).replace(/\s+/g, ' ').trim().slice(-160);
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
