import * as nodePty from 'node-pty';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGENT_IDS, ORCH_AGENTS, QUOTA_PROVIDERS } from '../../src/shared/agentIds';
import type { AgentSessionInfo } from '../../src/shared/agents';
import type { CheckResult } from '../../src/shared/doctor';
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA } from '../../src/shared/settings';
import { ChatSendArgsSchema, TaskCreateArgsSchema } from '../../src/shared/orchestration';
import { ANTIGRAVITY_USAGE } from '../../src/shared/usage';
import { ANTIGRAVITY_CONFIG } from '../../src/main/agents/AntigravityAdapter';
import { AgentService } from '../../src/main/agents/AgentService';
import { aiMemorySupports, aiMemoryRunCommand } from '../../src/main/agents/aiMemory';
import { migrate, openDatabase } from '../../src/main/database/Database';
import { MIGRATIONS } from '../../src/main/database/migrations';
import { MessageRepository } from '../../src/main/database/repositories/MessageRepository';
import { WorkspaceRepository } from '../../src/main/database/repositories/WorkspaceRepository';
import { LoopGuard } from '../../src/main/orchestrator/LoopGuard';
import { MessageBus, listNames } from '../../src/main/orchestrator/MessageBus';
import { CHECKS, interpretAntigravityAuth, type CheckContext } from '../../src/main/system/checks';
import { INSTALL_CATALOG, DOC_URLS } from '../../src/main/system/InstallCatalog';
import { PlatformDetector } from '../../src/main/system/PlatformDetector';
import { runCommand, type RunResult } from '../../src/main/system/ProcessRunner';
import { SystemDoctor, summarize } from '../../src/main/system/SystemDoctor';
import { WeeklyBudget } from '../../src/main/usage/WeeklyBudget';
import { FakeToolDir, SPECS } from '../helpers/fakeTools';

const rr = (exitCode: number | null, stdout = '', stderr = ''): RunResult => ({ exitCode, stdout, stderr, timedOut: false, notFound: false, permissionDenied: false, spawnError: null, signal: null } as unknown as RunResult);

describe('Antigravity: configuração da CLI oficial', () => {
  it('usa só comandos documentados e nunca flags que desligam aprovações', () => {
    expect(ANTIGRAVITY_CONFIG).toMatchObject({ id: 'antigravity', name: 'Google Antigravity', tool: 'agy', agentArgs: [], loginArgs: ['login'] });
    expect(ANTIGRAVITY_CONFIG.permissionArgs).toEqual({ 'cli-default': [], 'read-only': ['--mode', 'plan'] });
    const all = JSON.stringify(ANTIGRAVITY_CONFIG);
    for (const banned of ['--dangerously-skip-permissions', '"auto"', '"-p"', '--print', 'always-proceed']) expect(all).not.toContain(banned);
    expect(ANTIGRAVITY_CONFIG.capabilities).toMatchObject({ interactive: true, automatable: false });
  });

  it('é o terceiro agente, no Dev Orchestrator e no limite semanal', () => {
    expect(AGENT_IDS).toEqual(['claude', 'codex', 'antigravity']);
    expect(ORCH_AGENTS).toContain('antigravity');
    expect(QUOTA_PROVIDERS).toContain('antigravity');
  });

  it('ai-memory: sem harness para o Antigravity (inicia direto)', () => {
    expect(aiMemorySupports('antigravity')).toBe(false);
    expect(aiMemorySupports('claude')).toBe(true);
    expect(() => aiMemoryRunCommand('/x/ai-memory', 'antigravity', '/x/agy', [])).toThrow(/harness/);
  });

  it('catálogo: só instaladores oficiais, nunca executados pelo app', () => {
    const entries = INSTALL_CATALOG.filter((e) => e.dependency === 'antigravity');
    expect(entries.map((e) => e.id).sort()).toEqual(['antigravity-script-cmd', 'antigravity-script-posix', 'antigravity-script-windows']);
    for (const e of entries) { expect(e.command).toBeNull(); expect(e.sourceUrl.startsWith('https://antigravity.google/')).toBe(true); }
    expect(entries.find((e) => e.id === 'antigravity-script-windows')!.manualCommand).toBe('irm https://antigravity.google/cli/install.ps1 | iex');
    expect(entries.find((e) => e.id === 'antigravity-script-posix')!.manualCommand).toBe('curl -fsSL https://antigravity.google/cli/install.sh | bash');
    expect(entries.find((e) => e.id === 'antigravity-script-posix')!.platforms).toEqual(['darwin', 'linux']);
    expect(DOC_URLS['antigravity-troubleshooting']).toBe('https://antigravity.google/docs/cli/troubleshooting/');
  });
});

describe('Antigravity: conta pelo código de saída de `agy login --status`', () => {
  it('0 = conectado, 1 = não conectado, outro = desconhecido (nunca vira login)', () => {
    expect(interpretAntigravityAuth(rr(0))).toMatchObject({ state: 'ok' });
    expect(interpretAntigravityAuth(rr(1, '', 'Not signed in'))).toMatchObject({ state: 'unauthenticated', action: { kind: 'login', agent: 'antigravity' } });
    expect(interpretAntigravityAuth(rr(7))).toMatchObject({ state: 'unknown' });
    expect(interpretAntigravityAuth(rr(null))).toMatchObject({ state: 'unknown' });
  });
});

describe('Antigravity: detecção do executável', () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'devfusion agy ')); });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it.skipIf(process.platform !== 'win32')('Windows: acha agy.exe em %LOCALAPPDATA%\\agy\\bin fora do PATH (caminho com espaços)', () => {
    const local = join(root, 'App Data', 'Local');
    mkdirSync(join(local, 'agy', 'bin'), { recursive: true });
    const exe = join(local, 'agy', 'bin', 'agy.exe');
    writeFileSync(exe, '');
    const d = new PlatformDetector({ platform: 'win32', env: { USERPROFILE: root, LOCALAPPDATA: local, PATH: 'C:\\Windows' }, home: root });
    expect(d.locate('agy').found).toEqual({ path: exe, source: 'known-location' });
    // O processo da CLI recebe o diretório no PATH (o instalador só altera o PATH de terminais novos).
    expect(d.childEnv()['PATH']!.split(';')).toContain(join(local, 'agy', 'bin'));
  });

  it.skipIf(process.platform === 'win32')('macOS/Linux: acha ~/.local/bin/agy mesmo com o PATH mínimo de apps abertos pelo Finder', () => {
    mkdirSync(join(root, '.local', 'bin'), { recursive: true });
    const exe = join(root, '.local', 'bin', 'agy');
    writeFileSync(exe, '#!/bin/sh\n'); chmodSync(exe, 0o755);
    const d = new PlatformDetector({ platform: process.platform, env: { HOME: root, PATH: '/usr/bin:/bin' }, home: root });
    expect(d.locate('agy').found).toEqual({ path: exe, source: 'known-location' });
  });

  it.skipIf(process.platform === 'win32')('caminho configurado (com espaços) tem prioridade; inválido é avisado', () => {
    const tools = new FakeToolDir('devfusion fake agy ');
    try {
      const custom = tools.add('agy', SPECS.agy());
      const d = new PlatformDetector({ env: { DEVFUSION_TOOL_PATH: '', HOME: root } });
      expect(d.locate('agy', custom)).toEqual({ found: { path: custom, source: 'configured' }, configuredInvalid: false });
      expect(d.locate('agy', join(root, 'nao existe', 'agy'))).toEqual({ found: null, configuredInvalid: true });
    } finally { tools.cleanup(); }
  });
});

describe.skipIf(process.platform === 'win32')('Antigravity no System Doctor (CLI falsa)', () => {
  let tools: FakeToolDir; let dir: string;
  beforeEach(() => { tools = new FakeToolDir(); dir = mkdtempSync(join(tmpdir(), 'devfusion-ud-')); });
  afterEach(() => { tools.cleanup(); rmSync(dir, { recursive: true, force: true }); });
  const ctx = (cliPaths: Partial<CheckContext['cliPaths']> = {}): CheckContext => ({
    detector: new PlatformDetector({ env: { DEVFUSION_TOOL_PATH: tools.dir, HOME: process.env['HOME'] } }), run: runCommand,
    cliPaths: { git: null, claude: null, codex: null, antigravity: null, ...cliPaths }, userDataDir: dir, workspacePath: null, minFreeDiskBytes: 1,
    freeDiskBytes: async () => 1e12, connect: async () => ({ ok: true, ms: 1 }), connectivityTargets: { anthropic: { host: 'a', port: 1 }, openai: { host: 'o', port: 1 } },
    ptyProbe: async () => ({ ok: true, ms: 1 }),
  });
  const doctor = (c = ctx()) => new SystemDoctor({ context: () => c });
  const byId = (r: CheckResult[], id: string) => r.find((x) => x.id === id)!;

  it('ausente: opcional, com ação de instalar; não bloqueia nem muda o modo', async () => {
    const r = await doctor().run(['antigravity']);
    expect(byId(r.results, 'antigravity')).toMatchObject({ state: 'optional', requirement: 'optional', action: { kind: 'install', dependency: 'antigravity' } });
    expect(byId(r.results, 'antigravity').detail).toContain('~/.local/bin');
    expect(byId(r.results, 'antigravity-auth').state).toBe('optional');
    expect(r.summary.blockingIssues).toBe(0);
  });

  it('instalado e conectado: versão, caminho e conta ok; conta não conectada pede login oficial', async () => {
    tools.add('agy', SPECS.agy(true));
    let r = await doctor().run(['antigravity']);
    expect(byId(r.results, 'antigravity')).toMatchObject({ state: 'ok', version: 'agy 1.5.22' });
    expect(byId(r.results, 'antigravity-auth')).toMatchObject({ state: 'ok' });
    tools.add('agy', SPECS.agy(false));
    r = await doctor().run(['antigravity']);
    expect(byId(r.results, 'antigravity-auth')).toMatchObject({ state: 'unauthenticated', action: { kind: 'login', agent: 'antigravity' } });
    tools.add('agy', SPECS.agy('weird'));
    r = await doctor().run(['antigravity']);
    expect(byId(r.results, 'antigravity-auth').state).toBe('unknown');
  });

  it('caminho configurado fora do PATH é usado', async () => {
    const other = new FakeToolDir('devfusion outro dir ');
    try {
      const agy = other.add('agy', SPECS.agy(true));
      const r = await doctor(ctx({ antigravity: agy })).run(['antigravity']);
      expect(byId(r.results, 'antigravity')).toMatchObject({ state: 'ok', detail: 'Encontrado via caminho configurado.' });
    } finally { other.cleanup(); }
  });

  it('qualquer par de agentes prontos é colaboração completa', () => {
    const ok = (id: string): CheckResult => ({ id, state: 'ok' } as CheckResult);
    expect(summarize([ok('codex'), ok('codex-auth'), ok('antigravity'), ok('antigravity-auth')]).mode).toBe('full');
    expect(summarize([ok('antigravity'), ok('antigravity-auth')])).toMatchObject({ readyAgents: ['antigravity'], mode: 'individual' });
  });
});

describe.skipIf(process.platform === 'win32')('Antigravity no AgentService (PTY real, CLI falsa)', () => {
  let tools: FakeToolDir; let ws: string; let svc: AgentService; let states: AgentSessionInfo[]; let out: Record<string, string>;
  let revalidate: ReturnType<typeof vi.fn<(checks: unknown[]) => Promise<undefined>>>;
  const make = (orchestratorArgs?: () => string[]) => {
    states = []; out = { claude: '', codex: '', antigravity: '' }; revalidate = vi.fn(async () => undefined);
    svc = new AgentService({
      detector: new PlatformDetector({ env: { DEVFUSION_TOOL_PATH: tools.dir, HOME: process.env['HOME'], GEMINI_API_KEY: 'nao-pode-vazar' } }),
      ptyFactory: nodePty, terminalOptions: { interruptGraceMs: 300, termGraceMs: 300 },
      configuredPaths: () => ({ claude: null, codex: null, antigravity: null }), doctorResult: () => null,
      workspacePath: () => ws, revalidate, emitState: (i) => states.push(i), emitData: (a, d) => { out[a] += d; },
      orchestratorArgs,
    });
    return svc;
  };
  const last = (agent: string) => [...states].reverse().find((s) => s.agent === agent)!;
  beforeEach(() => { tools = new FakeToolDir(); ws = mkdtempSync(join(tmpdir(), 'devfusion ws ')); });
  afterEach(async () => { await svc?.stopAll(); tools.cleanup(); rmSync(ws, { recursive: true, force: true }); });

  it('três agentes ativos ao mesmo tempo, PTYs independentes e sem chaves de API no ambiente', async () => {
    tools.add('claude', SPECS.interactiveAgent('claude')); tools.add('codex', SPECS.interactiveAgent('codex')); tools.add('agy', SPECS.interactiveAgent('antigravity'));
    make();
    for (const a of AGENT_IDS) await svc.start(a, 'agent', 80, 24);
    expect(last('antigravity')).toMatchObject({ status: 'running', kind: 'agent', command: 'agy' });
    await vi.waitFor(() => { for (const a of AGENT_IDS) expect(out[a]).toContain(`${a} falso`); });
    svc.terminals.write('antigravity', 'env\r');
    await vi.waitFor(() => expect(out['antigravity']).toMatch(/cwd=.* keys= term=xterm-256color/));
    expect(out['antigravity']).toContain(`cwd=${realpathSync(ws)}`);
    expect(out['claude']).not.toContain('env');
    await svc.stop('antigravity');
    expect(last('antigravity').status).toBe('completed');
    expect(last('claude').status).toBe('running');
    await svc.stopAll();
    expect(svc.list().every((s) => s.status !== 'running')).toBe(true);
  });

  it('somente leitura inicia com --mode plan; mensagem é colada sem Enter; interromper envia Ctrl+C', async () => {
    const argvLog = join(ws, 'argv.json');
    tools.add('agy', SPECS.interactiveAgent('antigravity', { argvLog, ignoreSigint: true }));
    make();
    await svc.start('antigravity', 'agent', 80, 24, 'read-only');
    await vi.waitFor(() => expect(out['antigravity']).toContain('antigravity falso'));
    expect(JSON.parse(readFileSync(argvLog, 'utf8'))).toEqual(['--mode', 'plan']);
    expect(last('antigravity')).toMatchObject({ permission: 'read-only', command: 'agy --mode plan' });
    await svc.adapter('antigravity').sendMessage('linha 1\nlinha 2');
    await new Promise((r) => setTimeout(r, 300));
    expect(out['antigravity']).not.toContain('eco: linha 1'); // nada foi enviado sem o Enter do usuário
    await svc.adapter('antigravity').interrupt();
    await vi.waitFor(() => expect(out['antigravity']).toContain('[SIGINT]'));
    expect(last('antigravity').status).toBe('running');
  });

  it('login roda `agy login` e revalida a conta; falha do processo vira "failed"', async () => {
    tools.add('agy', SPECS.interactiveAgent('antigravity', { loggedIn: false }));
    make();
    await svc.start('antigravity', 'login', 80, 24);
    expect(last('antigravity')).toMatchObject({ kind: 'login', command: 'agy login' });
    await vi.waitFor(() => expect(last('antigravity').status).toBe('completed'));
    expect(revalidate).toHaveBeenCalledWith(['antigravity-auth']);
    await svc.start('antigravity', 'agent', 80, 24);
    await vi.waitFor(() => expect(out['antigravity']).toContain('>'));
    svc.terminals.write('antigravity', 'fail\r');
    await vi.waitFor(() => expect(last('antigravity')).toMatchObject({ status: 'failed', exitCode: 3 }));
  });

  it('inicia dentro de um worktree (cwd do processo)', async () => {
    tools.add('agy', SPECS.interactiveAgent('antigravity'));
    const wt = join(ws, 'wt um'); mkdirSync(wt);
    make();
    await svc.start('antigravity', 'agent', 80, 24, 'cli-default', { path: wt, id: '00000000-0000-4000-8000-000000000001', name: 'wt um' });
    expect(last('antigravity').location).toEqual({ kind: 'worktree', id: '00000000-0000-4000-8000-000000000001', name: 'wt um' });
    await vi.waitFor(() => expect(out['antigravity']).toContain('antigravity falso'));
    svc.terminals.write('antigravity', 'env\r');
    await vi.waitFor(() => expect(out['antigravity']).toContain(`cwd=${realpathSync(wt)}`));
  });
});

describe('Antigravity no AgentService (sem processo)', () => {
  it('CLI ausente falha com mensagem antes de abrir processo, também como orquestrador', async () => {
    const tools = new FakeToolDir(); const ws = mkdtempSync(join(tmpdir(), 'devfusion-ws-'));
    const orchestratorArgs = vi.fn(() => []);
    const svc = new AgentService({
      detector: new PlatformDetector({ env: { DEVFUSION_TOOL_PATH: tools.dir } }), ptyFactory: nodePty,
      configuredPaths: () => ({ claude: null, codex: null, antigravity: null }), doctorResult: () => null,
      workspacePath: () => ws, revalidate: async () => undefined, emitState: () => undefined, emitData: () => undefined, orchestratorArgs,
    });
    try {
      await expect(svc.start('antigravity', 'agent', 80, 24)).rejects.toThrow(/Google Antigravity não foi encontrado/);
      await expect(svc.start('antigravity', 'agent', 80, 24, 'cli-default', undefined, true)).rejects.toThrow(/Google Antigravity não foi encontrado/);
    } finally { await svc.stopAll(); tools.cleanup(); rmSync(ws, { recursive: true, force: true }); }
  });
});

describe('chat e tarefas com três agentes', () => {
  let delivered: Array<[string, string]>; let running: Set<string>;
  const bus = () => {
    const db = openDatabase(':memory:'); migrate(db);
    const wsId = new WorkspaceRepository(db).upsert('/tmp/ws-agy', 'ws').id;
    return new MessageBus({ repo: new MessageRepository(db), guard: new LoopGuard(), workspaceId: () => wsId, isRunning: (a) => running.has(a), deliver: async (a, t) => { delivered.push([a, t]); }, emit: () => undefined });
  };
  beforeEach(() => { delivered = []; running = new Set(); });

  it('"todos os abertos" cola só nos agentes com sessão; encaminhar do Antigravity leva o cabeçalho de procedência', async () => {
    running = new Set(['claude', 'antigravity']);
    const b = bus();
    await b.send({ kind: 'message', sender: 'user', to: 'all', content: 'oi' });
    expect(delivered.map((d) => d[0])).toEqual(['claude', 'antigravity']);
    delivered = [];
    await b.send({ kind: 'forward', sender: 'antigravity', to: 'claude', content: 'resultado' });
    expect(delivered[0]![1]).toMatch(/^\[Encaminhado pelo usuário via DevFusion\. Conteúdo produzido por Google Antigravity/);
    await expect(b.send({ kind: 'forward', sender: 'antigravity', to: 'antigravity', content: 'x' })).rejects.toThrow(/si mesmo/);
    running = new Set();
    await expect(b.send({ kind: 'message', sender: 'user', to: 'all', content: 'ninguém' })).rejects.toThrow(/Nenhum agente/);
    await expect(b.send({ kind: 'message', sender: 'user', to: 'antigravity', content: 'parado' })).rejects.toThrow(/Inicie Google Antigravity/);
    expect(listNames(['claude', 'codex', 'antigravity'])).toBe('Claude Code, Codex e Google Antigravity');
  });

  it('IPC aceita o Antigravity e o legado "both"; tarefa exige agentes diferentes', () => {
    for (const to of ['antigravity', 'both', 'all']) expect(ChatSendArgsSchema.safeParse({ to, content: 'x' }).success).toBe(true);
    expect(ChatSendArgsSchema.safeParse({ to: 'gemini', content: 'x' }).success).toBe(false);
    const task = { title: 'Tarefa', description: '', criteria: [], developer: 'antigravity', reviewer: 'codex' };
    expect(TaskCreateArgsSchema.safeParse(task).success).toBe(true);
    expect(TaskCreateArgsSchema.safeParse({ ...task, reviewer: 'antigravity' }).success).toBe(false);
  });
});

describe('persistência e retrocompatibilidade', () => {
  it('configurações gravadas antes do Antigravity continuam válidas; agentes visíveis validados', () => {
    expect(SETTINGS_SCHEMA.cliPaths.parse({ git: null, claude: '/opt/claude', codex: null })).toEqual({ git: null, claude: '/opt/claude', codex: null, antigravity: null });
    expect(SETTINGS_SCHEMA.cliPaths.parse({ git: null, claude: null, codex: null, antigravity: 'C:\\Users\\Fulano de Tal\\AppData\\Local\\agy\\bin\\agy.exe' }).antigravity).toContain('Fulano de Tal');
    expect(DEFAULT_SETTINGS.visibleAgents).toEqual(['claude', 'codex']);
    for (const bad of [[], ['claude', 'claude'], ['gemini']]) expect(SETTINGS_SCHEMA.visibleAgents.safeParse(bad).success).toBe(false);
    expect(SETTINGS_SCHEMA.visibleAgents.safeParse(['antigravity']).success).toBe(true);
  });

  it('migração 6 preserva registros de um banco da versão 5 e libera o Antigravity', () => {
    const dir = mkdtempSync(join(tmpdir(), 'devfusion-db-'));
    try {
      const file = join(dir, 'v5.db');
      const old = openDatabase(file); migrate(old, MIGRATIONS.filter((m) => m.version <= 5));
      const now = new Date().toISOString();
      old.exec(`INSERT INTO workspaces (id, path, name, created_at) VALUES ('w1', '/p', 'p', '${now}');
        INSERT INTO sessions (id, workspace_id, agent_id, state, created_at, updated_at) VALUES ('s1', 'w1', 'codex', 'completed', '${now}', '${now}');
        INSERT INTO tasks (id, workspace_id, title, status, created_at, updated_at) VALUES ('t1', 'w1', 'T', 'draft', '${now}', '${now}');
        INSERT INTO worktrees (id, workspace_id, name, path, branch, base_ref, base_sha, agent, task_id, status, created_at, updated_at) VALUES ('k1', 'w1', 'n', '/wt', 'b', 'main', 'abc', 'claude', 't1', 'active', '${now}', '${now}');
        UPDATE tasks SET worktree_id = 'k1' WHERE id = 't1';`);
      expect(() => old.exec(`INSERT INTO worktrees (id, workspace_id, name, path, branch, base_ref, base_sha, agent, status, created_at, updated_at) VALUES ('k2', 'w1', 'n2', '/wt2', 'b2', 'main', 'abc', 'antigravity', 'active', '${now}', '${now}')`)).toThrow(/CHECK/);
      old.close();

      const db = openDatabase(file);
      expect(migrate(db)).toBe(MIGRATIONS.at(-1)!.version);
      expect(db.prepare('SELECT agent_id FROM sessions').all()).toEqual([{ agent_id: 'codex' }]);
      expect(db.prepare('SELECT worktree_id FROM tasks').get()).toEqual({ worktree_id: 'k1' }); // ON DELETE SET NULL não disparou
      expect(db.prepare('SELECT id, agent, task_id FROM worktrees').all()).toEqual([{ id: 'k1', agent: 'claude', task_id: 't1' }]);
      expect((db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number }).foreign_keys).toBe(1);
      db.exec(`INSERT INTO sessions (id, workspace_id, agent_id, state, created_at, updated_at) VALUES ('s2', 'w1', 'antigravity', 'running', '${now}', '${now}')`);
      db.exec(`INSERT INTO worktrees (id, workspace_id, name, path, branch, base_ref, base_sha, agent, status, created_at, updated_at) VALUES ('k2', 'w1', 'n2', '/wt2', 'b2', 'main', 'abc', 'antigravity', 'active', '${now}', '${now}')`);
      expect(() => db.exec(`INSERT INTO sessions (id, workspace_id, agent_id, state, created_at, updated_at) VALUES ('s3', 'nao-existe', 'claude', 'x', '${now}', '${now}')`)).toThrow(/FOREIGN KEY/);
      expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_worktrees_workspace'").get()).toBeTruthy();
      db.close();
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }, 30_000); // runner Windows: gravações do SQLite em disco são lentas (passou de 5 s no CI)

  it('antes da primeira leitura, o uso fica "consultando", sem números; o limite semanal conta o Antigravity', () => {
    expect(ANTIGRAVITY_USAGE).toMatchObject({ provider: 'antigravity', status: 'no-data', windows: [], plan: null, updatedAt: null });
    const dir = mkdtempSync(join(tmpdir(), 'devfusion-budget-'));
    try {
      const b = new WeeklyBudget({ file: join(dir, 'b.json'), settings: () => ({ enabled: true, percent: 1 }), emit: () => undefined, onStop: () => undefined });
      expect(b.blocked('antigravity')).toBeNull();
      expect(Object.keys(b.state().providers)).toEqual(['claude', 'codex', 'antigravity']);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('checks do Doctor estão registrados com ids estáveis', () => {
    expect(CHECKS.find((c) => c.id === 'antigravity')).toMatchObject({ group: 'agents', requirement: 'optional' });
    expect(CHECKS.find((c) => c.id === 'antigravity-auth')).toMatchObject({ group: 'accounts', dependsOn: 'antigravity' });
  });
});
