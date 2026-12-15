import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_ORCHESTRATOR, OrchestratorSettingsSchema, agyEffort, agyModelSlug, leadSlot, type OrchestratorSettings } from '../../src/shared/orchestrator';
import { resolveSpend } from '../../src/shared/spend';
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA } from '../../src/shared/settings';
import type { ProviderUsage, UsageReport } from '../../src/shared/usage';
import { AGY_LEAD_AGENT, AGY_LEAD_TOOLS, AGY_WORKER_SETTINGS, agyLeadArgs, agyWorkerScript, leadArgs, orchestratorInstructions, orchestratorPaths, prepareOrchestrator, type OrchestratorContext } from '../../src/main/orchestrator/DevOrchestrator';
import { WorkerMonitor } from '../../src/main/orchestrator/WorkerMonitor';
import { WorkerBroker, validateRequest } from '../../src/main/orchestrator/WorkerBroker';
import { PlatformDetector } from '../../src/main/system/PlatformDetector';
import type { RunResult } from '../../src/main/system/ProcessRunner';
import { parseAntigravityUsage, readAntigravityUsage } from '../../src/main/usage/AntigravityUsageReader';
import { UsageService } from '../../src/main/usage/UsageService';
import { WeeklyBudget } from '../../src/main/usage/WeeklyBudget';

let root: string;
const ctxFor = (over: Partial<OrchestratorContext> = {}, settings: OrchestratorSettings = DEFAULT_ORCHESTRATOR): OrchestratorContext => ({
  settings, ...orchestratorPaths(join(root, 'userData')), workspacePath: join(root, 'proj'), codexPath: join(root, 'bin', 'codex'),
  agyPath: join(root, 'bin', 'agy'), agyAgentsDir: join(root, 'gemini', 'agents'), aiMemoryPath: null, ...over,
});
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'devfusion-agy-orch-')); mkdirSync(join(root, 'proj')); mkdirSync(join(root, 'bin')); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const WIN = process.platform === 'win32';
const SH = new PlatformDetector().locateSh() ?? '/bin/sh';
const shEnv = (extra: NodeJS.ProcessEnv): NodeJS.ProcessEnv => ({ ...(WIN ? process.env : { PATH: '/usr/bin:/bin' }), ...extra });
const run = (file: string, args: string[], env: NodeJS.ProcessEnv = {}) => new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
  execFile(file, args, { env: shEnv(env), timeout: 20_000 }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, stdout, stderr }));
});

/** Saída real de `agy usage --json` (CLI 1.5.30, conta Google AI Pro, 2026-12-14), com números alterados. */
const REAL_USAGE = JSON.stringify({
  conversation_id: '', status: 'SUCCESS', response: 'Gemini Models\tWeekly Limit Remaining\t75%\t2026-12-21T20:30:55Z\n',
  duration_seconds: 0, num_turns: 0, usage: { input_tokens: 0, output_tokens: 0, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 0 },
  command: { name: 'usage', data: { description: 'Within each group, models share a weekly limit and a 5-hour limit.', groups: [
    { name: 'Claude and GPT models', description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5', buckets: [
      { id: '3p-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.9 },
      { id: '3p-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 1 },
    ] },
    { name: 'Gemini Models', description: 'Models within this group: Gemini 4 Neon', buckets: [
      { id: 'gemini-weekly', name: 'Weekly Limit Remaining', window: 'weekly', remaining_fraction: 0.75, reset_time: '2026-12-21T20:30:55Z' },
      { id: 'gemini-5h', name: 'Five Hour Limit Remaining', window: '5h', remaining_fraction: 0.5, reset_time: '2026-12-15T01:30:55Z' },
    ] },
  ] } },
});
const NOW = new Date('2026-12-14T21:00:00.000Z');
const rr = (exitCode: number | null, stdout = '', stderr = ''): RunResult => ({ exitCode, stdout, stderr, timedOut: false, cancelled: false, notFound: false, permissionDenied: false, spawnError: null, signal: null, durationMs: 1 });

describe('Antigravity: uso do plano por `agy usage --json`', () => {
  it('lê os dois grupos de modelos (Gemini primeiro), com uso = 1 − restante e reinício oficial', () => {
    const u = parseAntigravityUsage(REAL_USAGE, NOW);
    expect(u).toMatchObject({ provider: 'antigravity', status: 'ok', updatedAt: NOW.toISOString() });
    expect(u.windows).toEqual([
      { label: 'Gemini · Semanal (7 dias)', usedPercent: 25, resetsAt: '2026-12-21T20:30:55.000Z', windowMinutes: 10080 },
      { label: 'Gemini · 5 horas', usedPercent: 50, resetsAt: '2026-12-15T01:30:55.000Z', windowMinutes: 300 },
      { label: 'Claude/GPT · Semanal (7 dias)', usedPercent: 10, resetsAt: null, windowMinutes: 10080 },
      { label: 'Claude/GPT · 5 horas', usedPercent: 0, resetsAt: null, windowMinutes: 300 },
    ]);
  });

  it('formato diferente, JSON inválido ou falha não viram números', () => {
    expect(parseAntigravityUsage('{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"x","buckets":[{"window":"weekly","remaining":3}]}]}}}', NOW)).toMatchObject({ status: 'unavailable', windows: [] });
    expect(parseAntigravityUsage('Gemini Models\tWeekly\t100%', NOW)).toMatchObject({ status: 'error', windows: [] });
    expect(parseAntigravityUsage(JSON.stringify({ status: 'ERROR', error: 'x' }), NOW)).toMatchObject({ status: 'unavailable', windows: [] });
  });

  it('roda só `agy usage --json`; sem login pede login; sem CLI fica indisponível', async () => {
    const calls: Array<[string, readonly string[]]> = [];
    const ok = await readAntigravityUsage({ agyPath: () => '/x/agy', env: () => ({}), now: () => NOW, run: async (f, a) => { calls.push([f, a]); return rr(0, REAL_USAGE); } });
    expect(calls).toEqual([['/x/agy', ['usage', '--json']]]);
    expect(ok.status).toBe('ok');
    const out = await readAntigravityUsage({ agyPath: () => '/x/agy', env: () => ({}), run: async () => rr(1, '', 'Error: not signed in') });
    expect(out).toMatchObject({ status: 'unavailable', note: expect.stringContaining('login') });
    expect(await readAntigravityUsage({ agyPath: () => null, env: () => ({}) })).toMatchObject({ status: 'unavailable', windows: [] });
  });

  it('o serviço de uso inclui o Antigravity e mantém o último valor bom quando uma leitura falha', async () => {
    const ok = parseAntigravityUsage(REAL_USAGE, NOW);
    const answers: ProviderUsage[] = [ok, { ...ok, status: 'error', windows: [], note: 'Tempo esgotado.' }];
    const claude = { read: () => ({ ...ok, provider: 'claude' as const, status: 'no-data' as const, windows: [] }), watch: () => undefined, stop: () => undefined };
    const svc = new UsageService({ readCodex: async () => ({ ...ok, provider: 'codex', status: 'no-data', windows: [] }), readAntigravity: async () => answers.shift()!, claude: claude as never, emit: () => undefined });
    expect((await svc.refresh()).antigravity.windows).toHaveLength(4);
    const after = (await svc.refresh()).antigravity;
    expect(after.windows).toHaveLength(4);
    expect(after.note).toContain('Última atualização falhou');
  });
});

describe('Antigravity no limite semanal', () => {
  const report = (agy: ProviderUsage): UsageReport => {
    const none = (p: 'claude' | 'codex'): ProviderUsage => ({ ...agy, provider: p, status: 'no-data', windows: [] });
    return { claude: none('claude'), codex: none('codex'), antigravity: agy };
  };
  const agyAt = (geminiWeek: number, claudeWeek: number, at: Date): ProviderUsage => ({
    provider: 'antigravity', status: 'ok', plan: null, updatedAt: at.toISOString(), source: 's', note: null, extras: {},
    windows: [
      { label: 'Gemini · Semanal (7 dias)', usedPercent: geminiWeek, resetsAt: '2026-12-21T20:30:55.000Z', windowMinutes: 10080 },
      { label: 'Claude/GPT · Semanal (7 dias)', usedPercent: claudeWeek, resetsAt: null, windowMinutes: 10080 },
    ],
  });

  it('conta o grupo mais gasto, para e bloqueia o Antigravity no limite', () => {
    let clock = NOW.getTime();
    const stops: string[] = [];
    const b = new WeeklyBudget({ file: join(root, 'b.json'), settings: () => ({ enabled: true, percent: 5 }), emit: () => undefined, onStop: (a) => stops.push(a), now: () => clock });
    b.restart(report(agyAt(10, 30, new Date(clock))));
    expect(b.state().providers.antigravity).toMatchObject({ baseline: 30, spent: 0 });
    clock += 60 * 60_000;
    b.observe(report(agyAt(10, 33, new Date(clock))));
    expect(b.state().providers.antigravity.spent).toBe(3);
    expect(b.blocked('antigravity')).toBeNull();
    clock += 60 * 60_000;
    b.observe(report(agyAt(10, 36, new Date(clock))));
    expect(stops).toEqual(['antigravity']);
    expect(b.blocked('antigravity')).toMatch(/Limite semanal de 5% atingido/);
    expect(b.blocked('claude')).toBeNull();
  });

  it('contagem gravada antes do Antigravity continua válida', () => {
    const meter = { baseline: 1, current: 2, spent: 1, stop: null, resetsAt: null, readAt: null, steps: [] };
    writeFileSync(join(root, 'old.json'), JSON.stringify({ startedAt: NOW.toISOString(), claude: meter, codex: meter }));
    const b = new WeeklyBudget({ file: join(root, 'old.json'), settings: () => ({ enabled: true, percent: 15 }), emit: () => undefined, onStop: () => undefined });
    expect(b.state().providers.claude.spent).toBe(1);
    expect(b.state().providers.antigravity).toMatchObject({ baseline: null, spent: 0 });
  });
});

describe('Antigravity no Dev Orchestrator: configuração', () => {
  it('slug do modelo respeita o esforço que cada modelo aceita', () => {
    expect(agyModelSlug({ model: 'gemini-4-neon', effort: 'high' })).toBe('gemini-4-neon-high');
    expect(agyModelSlug({ model: 'gemini-4-neon', effort: 'max' })).toBe('gemini-4-neon-xhigh');
    expect(agyModelSlug({ model: 'gemini-4-carbon', effort: 'xhigh' })).toBe('gemini-4-carbon-high');
    expect(agyModelSlug({ model: 'claude-opus-5-5', effort: 'max' })).toBe('claude-opus-5-5-high');
    expect(agyEffort('gemini-4-hydrogen', 'low')).toBe('low');
    expect(leadSlot(DEFAULT_ORCHESTRATOR, 'antigravity')).toEqual({ model: 'gemini-4-neon', effort: 'high' });
  });

  it('configurações salvas antes do Antigravity ganham os padrões dele', () => {
    const old = JSON.parse(JSON.stringify(DEFAULT_ORCHESTRATOR)) as Record<string, unknown> & { roster: Record<string, Record<string, unknown>> };
    delete old['leadAntigravity'];
    for (const t of Object.values(old.roster)) delete t['antigravity'];
    expect(OrchestratorSettingsSchema.parse(old)).toEqual(DEFAULT_ORCHESTRATOR);
    expect(SETTINGS_SCHEMA.orchestrator.parse({ ...DEFAULT_SETTINGS.orchestrator, lead: 'antigravity' }).lead).toBe('antigravity');
    // Quatro telas é opcional; configurações antigas abrem com três.
    expect(DEFAULT_ORCHESTRATOR.fourColumns).toBe(false);
    expect(SETTINGS_SCHEMA.orchestrator.parse({ ...DEFAULT_SETTINGS.orchestrator, fourColumns: true }).fourColumns).toBe(true);
  });

  it('níveis de gasto e Eco também valem para o Antigravity', () => {
    expect(resolveSpend({ ...DEFAULT_ORCHESTRATOR, spend: 'ultra-baixo' }).roster.trivial.antigravity).toEqual({ model: 'gemini-4-hydrogen', effort: 'low' });
    const eco = resolveSpend({ ...DEFAULT_ORCHESTRATOR, eco: true });
    expect(eco.leadAntigravity).toEqual({ model: 'gemini-4-neon', effort: 'medium' });
    expect(eco.roster.critica.antigravity).toEqual(DEFAULT_ORCHESTRATOR.roster.critica.antigravity);
  });
});

describe('Antigravity como orquestrador', () => {
  it('agente personalizado oficial (`--agent`) com as instruções, ferramentas de leitura e terminal, sem escrita', () => {
    const ctx = ctxFor();
    const args = agyLeadArgs(ctx);
    expect(args).toEqual(['--agent', AGY_LEAD_AGENT, '--model', 'gemini-4-neon-high', '--add-dir', ctx.requestsDir]);
    expect(leadArgs(ctx, 'antigravity', null)).toEqual(args);
    const file = readFileSync(join(ctx.agyAgentsDir!, `${AGY_LEAD_AGENT}.md`), 'utf8');
    expect(file.startsWith(`---\nname: ${AGY_LEAD_AGENT}\n`)).toBe(true);
    expect(file).toContain(`tools: [${AGY_LEAD_TOOLS.join(', ')}]`);
    expect(file).toContain('subagent: false');
    expect(AGY_LEAD_TOOLS).toContain('run_command');
    expect(AGY_LEAD_TOOLS.some((t) => /write|replace|edit/.test(t))).toBe(false);
    expect(file).toContain('Workers do Claude não estão disponíveis com o Antigravity como orquestrador');
    // Pedidos passam pelo DevFusion (terminal do Antigravity é isolado): o líder usa o script de pedido.
    expect(file).toContain(WIN ? 'devfusion-dispatch.ps1' : 'devfusion-dispatch.sh');
    expect(file).not.toContain('devfusion-agy-worker.sh');
    for (const banned of ['--dangerously-skip-permissions', 'always-proceed', '--mode auto']) expect(JSON.stringify(args) + file).not.toContain(banned);
  });

  it('no Windows o pedido de worker usa o PowerShell (o Git Bash não abre no terminal isolado do Antigravity)', () => {
    const text = orchestratorInstructions(ctxFor({ platform: 'win32', shPath: 'C:\\Git\\bin\\sh.exe', dispatchPs1Path: 'C:\\o\\devfusion-dispatch.ps1' }), 'antigravity');
    expect(text).toContain("powershell -NoProfile -ExecutionPolicy Bypass -File 'C:\\o\\devfusion-dispatch.ps1' antigravity <classe> '<pasta>' '<tarefa>'");
    expect(text).toContain("devfusion-dispatch.ps1' codex <classe>");
    // Com Claude ou Codex no centro, nada muda: o script do worker é chamado direto.
    expect(orchestratorInstructions(ctxFor({ platform: 'win32', shPath: 'C:\\Git\\bin\\sh.exe' }), 'codex')).toContain("& 'C:\\Git\\bin\\sh.exe'");
    expect(text).toContain('| complexa | ');
    expect(text).toContain('Gemini 4 Neon, alto');
  });

  it('sem o `agy` instalado, as instruções dizem que os workers do Antigravity estão indisponíveis', () => {
    expect(orchestratorInstructions(ctxFor({ agyPath: null }), 'claude')).toContain('Workers do Antigravity indisponíveis');
  });
});

/** agy falso: registra argv e cwd, emite NDJSON como `agy -p --output-format stream-json` (printf: o `echo` do sh interpreta `\n`). */
const FAKE_AGY = `#!/bin/sh
printf '%s\\n' "$@" > "$ARGV_LOG"
pwd > "$CWD_LOG"
prompt=""
while [ $# -gt 0 ]; do case "$1" in -p) prompt=$2; shift 2 ;; *) shift ;; esac; done
printf '%s\\n' '{"event":"init","conversation_id":"c1","init":{"cwd":"x","tools":["run_command"],"permission_mode":"proceed-in-sandbox"}}'
printf '%s\\n' '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":1,"state":"DONE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"npm test"}}}}'
case "$prompt" in *falhar*) printf '%s\\n' '{"event":"result","result":{"conversation_id":"c1","status":"ERROR","error":"modelo recusou","response":"","duration_seconds":1,"num_turns":1}}'; exit 0 ;; esac
printf '%s\\n' '{"event":"step_update","step_update":{"conversation_id":"c1","step_index":2,"state":"DONE","step_type":"agent_response","text_delta":"feito"}}'
printf '%s\\n' '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"feito\\n","duration_seconds":1,"num_turns":1,"usage":{"input_tokens":20,"output_tokens":7,"thinking_tokens":1,"cache_read_tokens":0,"total_tokens":27}}}'
`;

describe('Antigravity como worker (script real com CLI falsa)', { timeout: 40_000 }, () => {
  let ctx: OrchestratorContext; let monitor: WorkerMonitor; let argvLog: string; let cwdLog: string;
  beforeEach(() => {
    writeFileSync(join(root, 'bin', 'agy'), FAKE_AGY); chmodSync(join(root, 'bin', 'agy'), 0o755);
    argvLog = join(root, 'argv.txt'); cwdLog = join(root, 'cwd.txt');
    ctx = ctxFor({}, { ...DEFAULT_ORCHESTRATOR, maxParallel: 1 });
    prepareOrchestrator(ctx);
    monitor = new WorkerMonitor({ eventsDir: ctx.eventsDir, emit: () => undefined, shorten: (p) => p.replace(root, '~') });
    monitor.begin('antigravity', ctx.settings);
  });
  afterEach(() => { monitor.stopAll(); monitor.dispose(); });

  it('script gerado: headless oficial, edições só na pasta, terminal no sandbox, nunca sem aprovações', () => {
    const s = agyWorkerScript(ctx);
    expect(s).toContain('--output-format stream-json --model "$slug" --mode accept-edits --sandbox --settings');
    expect(JSON.parse(AGY_WORKER_SETTINGS)).toEqual({ toolPermission: 'proceed-in-sandbox' });
    expect(s).toContain('complexa) model=gemini-4-neon; effort=high; slug=gemini-4-neon-high ;;');
    expect(s).toContain('agy.blocked');
    for (const banned of ['--dangerously-skip-permissions', 'always-proceed', '--mode auto']) expect(s).not.toContain(banned);
    expect(existsSync(ctx.agyScriptPath!)).toBe(true);
  });

  it('dispara `agy -p` na pasta da tarefa e o monitor mostra atividade, resposta e tokens', async () => {
    const r = await run(SH, [ctx.agyScriptPath!, 'complexa', ctx.workspacePath, "revisar 'login'"], { ARGV_LOG: argvLog, CWD_LOG: cwdLog });
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('(complexa, gemini-4-neon, esforço high) terminou com código 0');
    expect(r.stdout).toContain('"status":"SUCCESS"');
    // O prompt tem quebras de linha: o argv registrado (um por linha) é lido pelo começo e pelo fim.
    const log = readFileSync(argvLog, 'utf8');
    const argv = log.trim().split('\n');
    expect(argv[0]).toBe('-p');
    expect(log).toContain("Você é um worker do DevFusion");
    expect(log).toContain("\n\nTarefa: revisar 'login'\n");
    expect(argv.slice(-9)).toEqual(['--output-format', 'stream-json', '--model', 'gemini-4-neon-high', '--mode', 'accept-edits', '--sandbox', '--settings', AGY_WORKER_SETTINGS]);
    expect(readFileSync(cwdLog, 'utf8').trim().toLowerCase()).toContain('proj');
    const [w] = monitor.refresh().workers;
    expect(w).toMatchObject({ provider: 'antigravity', name: 'agy -p', tier: 'complexa', model: 'gemini-4-neon', effort: 'high', status: 'completed', activity: '$ npm test', output: 'feito', tokens: { input: 20, output: 7 } });
  });

  it('resultado com erro vira falha com a mensagem; limite semanal recusa novos workers', async () => {
    await run(SH, [ctx.agyScriptPath!, 'trivial', ctx.workspacePath, 'falhar agora'], { ARGV_LOG: argvLog, CWD_LOG: cwdLog });
    expect(monitor.refresh().workers[0]).toMatchObject({ status: 'failed', model: 'gemini-4-hydrogen', effort: 'low', output: 'ERROR: modelo recusou' });
    mkdirSync(join(root, 'userData', 'orchestrator'), { recursive: true });
    writeFileSync(ctx.agyBlockPath!, '');
    const blocked = await run(SH, [ctx.agyScriptPath!, 'trivial', ctx.workspacePath, 'x'], { ARGV_LOG: argvLog, CWD_LOG: cwdLog });
    expect(blocked.code).toBe(4);
    expect(blocked.stderr).toContain('limite semanal do Antigravity');
  });
});

describe('WorkerBroker: pedidos do orquestrador Antigravity', { timeout: 40_000 }, () => {
  let ctx: OrchestratorContext; let broker: WorkerBroker; let monitor: WorkerMonitor; let argvLog: string;
  beforeEach(() => {
    writeFileSync(join(root, 'bin', 'agy'), FAKE_AGY); chmodSync(join(root, 'bin', 'agy'), 0o755);
    argvLog = join(root, 'argv.txt');
    ctx = ctxFor();
    prepareOrchestrator(ctx);
    monitor = new WorkerMonitor({ eventsDir: ctx.eventsDir, emit: () => undefined, shorten: (p) => p });
    monitor.begin('antigravity', ctx.settings);
    broker = new WorkerBroker({ requestsDir: ctx.requestsDir!, shPath: () => SH, scripts: { codex: ctx.scriptPath, antigravity: ctx.agyScriptPath! }, env: () => shEnv({ ARGV_LOG: argvLog, CWD_LOG: join(root, 'cwd.txt') }) });
    broker.begin();
  });
  afterEach(() => { broker.end(); monitor.stopAll(); monitor.dispose(); });

  it('valida provedor, classe, pasta e tarefa antes de rodar qualquer coisa', () => {
    const ok = { provider: 'antigravity', tier: 'trivial', dir: root, task: 'x' };
    expect(validateRequest(ok)).toBeNull();
    expect(validateRequest({ ...ok, provider: 'rm -rf' })).toMatch(/provedor inválido/);
    expect(validateRequest({ ...ok, tier: 'urgente' })).toMatch(/classe inválida/);
    expect(validateRequest({ ...ok, dir: join(root, 'nao-existe') })).toMatch(/não existe/);
    expect(validateRequest({ ...ok, task: '  ' })).toMatch(/vazia/);
  });

  it('script de pedido (sh): o DevFusion roda o worker e devolve a resposta e o código', async () => {
    const r = await run(SH, [ctx.dispatchShPath!, 'antigravity', 'complexa', ctx.workspacePath, "revisar 'login'"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('pedido r-');
    expect(r.stdout).toContain('(complexa, gemini-4-neon, esforço high) terminou com código 0');
    expect(monitor.refresh().workers[0]).toMatchObject({ provider: 'antigravity', status: 'completed', task: "revisar 'login'" });
    expect(broker.pending()).toBe(0);
  });

  it('pedido inválido é recusado com código 2, sem disparar worker', async () => {
    const r = await run(SH, [ctx.dispatchShPath!, 'outro', 'trivial', ctx.workspacePath, 'x']);
    expect(r.code).toBe(2);
    expect(r.stdout).toContain('pedido recusado: provedor inválido');
    expect(existsSync(argvLog)).toBe(false);
  });

  it.skipIf(!WIN)('script de pedido (PowerShell, Windows): acentos chegam intactos e o código volta', async () => {
    const task = 'ação: revisar $HOME e 50%';
    const r = await run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ctx.dispatchPs1Path!, 'antigravity', 'trivial', ctx.workspacePath, task]);
    expect(r.code).toBe(0);
    expect(monitor.refresh().workers[0]).toMatchObject({ provider: 'antigravity', status: 'completed', task });
  });
});
