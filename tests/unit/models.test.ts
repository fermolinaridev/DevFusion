import { MIGRATIONS } from '../../src/main/database/migrations';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate, openDatabase, type Db } from '../../src/main/database/Database';
import { ModelCatalogRepository } from '../../src/main/database/repositories/ModelCatalogRepository';
import { claudeDocModels, observedClaudeModel, parseAgyModels, parseCodexModels, parseDistTags } from '../../src/main/models/discovery';
import { ProviderService, updateCommand, type ProviderServiceDeps } from '../../src/main/models/ProviderService';
import type { RunResult, RunOptions } from '../../src/main/system/ProcessRunner';
import { ClaudeStatuslineBridge, STATUSLINE_SCRIPT } from '../../src/main/usage/ClaudeStatuslineBridge';
import type { OrchAgentId } from '../../src/shared/agentIds';
import { applyReplacement, isNewerVersion, modelWarnings, selectableModels, type ModelsSnapshot } from '../../src/shared/models';
import { DEFAULT_ORCHESTRATOR, OrchestratorSettingsSchema, agyModelSlug, registerAgyEfforts } from '../../src/shared/orchestrator';
import { DEFAULT_SETTINGS, SETTINGS_SCHEMA } from '../../src/shared/settings';
import { claudeRank, codexRank, resolveSpend } from '../../src/shared/spend';

/** Formato real de `codex debug models` (CLI 0.177.4, campos usados + alguns internos), 2026-12-15. */
const CODEX_JSON = JSON.stringify({
  models: [
    { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', description: 'Our most capable and intuitive model.', visibility: 'list', priority: 1, supported_in_api: true, default_reasoning_level: 'low',
      supported_reasoning_levels: [{ effort: 'low' }, { effort: 'medium' }, { effort: 'high' }, { effort: 'xhigh' }, { effort: 'max' }, { effort: 'ultra' }, { effort: 'persistent' }], upgrade: null, base_instructions: 'x'.repeat(2000) },
    { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }], default_reasoning_level: 'low', upgrade: null },
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide', supported_reasoning_levels: [], upgrade: null },
    { slug: 'gpt-5.6-sol', display_name: 'GPT-5.6-Sol', visibility: 'hide', supported_reasoning_levels: [{ effort: 'low' }],
      upgrade: { model: 'gpt-6.2-sol', migration_markdown: 'GPT-5.6 Sol retires on December 23, 2026.', retirement_at: '2026-12-23T20:00:00Z' } },
    { slug: 'NOME INVÁLIDO; rm -rf', display_name: 'x' },
  ],
});
const AGY_TEXT = [
  'Fetching available models...',
  'gemini-4-neon-high\tGemini 4 Neon (High)', 'gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)', 'gemini-4-neon-low\tGemini 4 Neon (Low)',
  'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)', 'gemini-pro-orchestrator\tOrchestrator (Carbon)',
  'claude-opus-5-5-high\tClaude Opus 5.5 (High)', 'lixo sem tab', '',
].join('\n');

describe('descoberta: parsers das CLIs oficiais', () => {
  it('codex debug models: slug, nome, esforços conhecidos, ocultos e substituto com data', () => {
    const m = parseCodexModels(CODEX_JSON);
    expect(m.map((x) => x.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-reserve', 'gpt-5.6-sol']);
    expect(m[0]).toMatchObject({ label: 'GPT-6.3-Astra', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'low', hidden: false, replacement: null });
    expect(m[2]!.hidden).toBe(true);
    expect(m[3]).toMatchObject({ replacement: 'gpt-6.2-sol', retiresAt: '2026-12-23T20:00:00.000Z' });
    expect(() => parseCodexModels('não é json')).toThrow(/JSON/);
    expect(() => parseCodexModels('{"models":[]}')).toThrow();
    expect(() => parseCodexModels('{"models":[{"slug":"A B"}]}')).toThrow(/Nenhum/);
  });

  it('agy models: agrupa por nome base, esforços do sufixo, modelo sem esforço e linhas estranhas ignoradas', () => {
    const m = parseAgyModels(AGY_TEXT);
    expect(m.map((x) => x.id)).toEqual(['gemini-4-neon', 'gemini-4-carbon', 'gemini-pro-orchestrator', 'claude-opus-5-5']);
    expect(m[0]).toMatchObject({ label: 'Gemini 4 Neon', efforts: ['low', 'high', 'xhigh'] });
    expect(m[2]).toMatchObject({ label: 'Orchestrator (Carbon)', efforts: [] });
    expect(() => parseAgyModels('Fetching available models...\n')).toThrow(/Nenhum/);
  });

  it('Claude: lista da documentação (aliases e IDs) e IDs observados validados', () => {
    const ids = claudeDocModels().map((m) => m.id);
    expect(ids).toEqual(expect.arrayContaining(['opus', 'sonnet', 'haiku', 'fable', 'claude-opus-5-5', 'claude-sonnet-5-5']));
    expect(observedClaudeModel('claude-opus-5-5[1m]', 'Opus 5.5')).toMatchObject({ id: 'claude-opus-5-5', label: 'Opus 5.5' });
    expect(observedClaudeModel('gpt-6')).toBeNull();
    expect(observedClaudeModel('claude-$(rm)')).toBeNull();
    expect(observedClaudeModel(42)).toBeNull();
  });

  it('registro npm: dist-tags', () => {
    expect(parseDistTags({ latest: '2.1.347', stable: '2.1.345' })).toBe('2.1.347');
    expect(parseDistTags({ latest: '2.1.347', stable: '2.1.345' }, 'stable')).toBe('2.1.345');
    expect(parseDistTags({ latest: 'não' })).toBeNull();
    expect(parseDistTags(null)).toBeNull();
    expect(isNewerVersion('2.1.347', '2.1.346')).toBe(true);
    expect(isNewerVersion('2.1.346', '2.1.346')).toBe(false);
    expect(isNewerVersion('0.177.4', '0.200.0')).toBe(false);
  });
});

let db: Db;
beforeEach(() => { db = openDatabase(':memory:'); migrate(db); });
afterEach(() => db.close());

describe('catálogo no SQLite', () => {
  const codex = (slugs: string[], extra: object = {}) => ({ models: slugs.map((id) => ({ id, label: id, efforts: null, defaultEffort: null, hidden: false, replacement: null, retiresAt: null, description: null, ...extra })), source: 'cli' as const, complete: true, note: null });

  it('1ª sincronização vira referência; depois: novos, removidos (sem apagar) e descontinuados', () => {
    const repo = new ModelCatalogRepository(db);
    const t0 = new Date('2026-12-01T00:00:00Z');
    expect(repo.merge('codex', codex(['a', 'b']), t0).added).toEqual([]);
    repo.setSync('codex', { state: 'ok', last_ok_at: t0.toISOString() }, t0);
    expect(repo.list('codex', t0).map((m) => m.status)).toEqual(['active', 'active']);
    const t1 = new Date('2026-12-02T00:00:00Z');
    const r = repo.merge('codex', codex(['c', 'a']), t1);
    expect(r).toEqual({ added: ['c'], removed: ['b'], deprecated: [] });
    const list = repo.list('codex', t1);
    expect(Object.fromEntries(list.map((m) => [m.id, m.status]))).toEqual({ a: 'active', b: 'removed', c: 'new' });
    // Ordem da fonte preservada; "novo" expira depois de 7 dias.
    expect(list.map((m) => m.id).slice(0, 2)).toEqual(['c', 'a']);
    expect(repo.list('codex', new Date('2026-12-20T00:00:00Z')).find((m) => m.id === 'c')!.status).toBe('active');
    // Volta a aparecer: deixa de ser removido.
    repo.merge('codex', codex(['a', 'b', 'c']), t1);
    expect(repo.list('codex', t1).find((m) => m.id === 'b')!.status).toBe('active');
    expect(repo.merge('codex', codex(['a'], { replacement: 'c' }), t1).deprecated).toEqual(['a']);
  });

  it('lista parcial (fallback) não marca removidos; fonte fraca não rebaixa a forte', () => {
    const repo = new ModelCatalogRepository(db);
    repo.merge('codex', codex(['a', 'b']));
    repo.merge('codex', { ...codex(['a']), complete: false });
    expect(repo.list('codex').every((m) => m.status !== 'removed')).toBe(true);
    repo.merge('claude', { models: claudeDocModels(), source: 'docs', complete: true, note: null });
    repo.merge('claude', { models: [observedClaudeModel('claude-opus-5-5', 'Opus observado')!], source: 'observed', complete: false, note: null });
    expect(repo.list('claude').find((m) => m.id === 'claude-opus-5-5')).toMatchObject({ source: 'docs', label: 'Opus 5.5' });
  });
});

// ---------------------------------------------------------------------------------------------- serviço
type Fake = Record<string, Partial<RunResult> | ((args: readonly string[]) => Partial<RunResult>)>;
function runner(map: Fake, calls: string[] = []) {
  return async (file: string, args: readonly string[], _o: RunOptions): Promise<RunResult> => {
    const key = `${file.split('/').pop()} ${args.join(' ')}`;
    calls.push(key);
    const r = map[key] ?? map[`${file.split('/').pop()} *`];
    const v = typeof r === 'function' ? r(args) : r;
    return { exitCode: 1, signal: null, notFound: false, permissionDenied: false, timedOut: false, cancelled: false, stdout: '', stderr: 'comando desconhecido', durationMs: 1, spawnError: null, ...(v ?? {}) };
  };
}
const ok = (stdout: string): Partial<RunResult> => ({ exitCode: 0, stdout, stderr: '' });

function service(over: Partial<ProviderServiceDeps> & { fake?: Fake; calls?: string[] } = {}) {
  const events: unknown[] = [];
  const audits: string[] = [];
  const snaps: ModelsSnapshot[] = [];
  const fake: Fake = over.fake ?? {
    'claude --version': ok('2.1.346 (Claude Code)'), 'codex --version': ok('codex-cli 0.177.4'), 'agy --version': ok('1.5.31'),
    'codex debug models': ok(CODEX_JSON), 'agy models': ok(AGY_TEXT),
  };
  const svc = new ProviderService({
    repo: new ModelCatalogRepository(db),
    run: runner(fake, over.calls),
    locate: (p) => `/bin/${p === 'antigravity' ? 'agy' : p}`,
    locateTool: () => null,
    env: () => ({}),
    fetchJson: async (url) => (url.includes('claude-code') ? { latest: '2.1.347', stable: '2.1.345' } : { latest: '0.177.4' }),
    networkEnabled: () => true,
    auth: () => 'ok',
    observedClaude: () => ({ id: 'claude-opus-9-1', label: 'Opus 9.1' }),
    isBusy: () => false,
    confirm: async () => true,
    autoUpdate: () => false,
    orchestrator: () => DEFAULT_ORCHESTRATOR,
    revalidate: async () => undefined,
    onEvent: (e) => events.push(e),
    audit: (a) => audits.push(a),
    emit: (s) => snaps.push(s),
    log: { info: () => undefined, warn: () => undefined },
    retryDelayMs: 0,
    realpath: (p) => p,
    ...over,
  });
  return { svc, events, audits, snaps };
}

describe('ProviderService: sincronização', () => {
  it('sincroniza os três: versões, última versão (npm), modelos de cada fonte e nomes/esforços registrados', async () => {
    const { svc, snaps } = service();
    const s = await svc.sync();
    expect(s.providers.claude).toMatchObject({ installedVersion: '2.1.346', latestVersion: '2.1.347', updateAvailable: true, auth: 'ok' });
    expect(s.providers.claude.sync.state).toBe('ok');
    expect(s.providers.claude.models.map((m) => m.id)).toEqual(expect.arrayContaining(['opus', 'claude-opus-5-5', 'claude-opus-9-1']));
    expect(s.providers.claude.models.find((m) => m.id === 'claude-opus-9-1')!.source).toBe('observed');
    expect(s.providers.codex).toMatchObject({ installedVersion: '0.177.4', latestVersion: '0.177.4', updateAvailable: false });
    expect(s.providers.codex.models.find((m) => m.id === 'gpt-5.6-sol')!.status).toBe('deprecated');
    expect(s.providers.antigravity).toMatchObject({ installedVersion: '1.5.31', latestVersion: null, updateAvailable: false });
    expect(s.providers.antigravity.models.map((m) => m.id)).toContain('gemini-pro-orchestrator');
    // Selecionáveis: sem ocultos; o modelo salvo aparece mesmo fora da lista.
    const opts = selectableModels(s, 'codex', 'gpt-velho');
    expect(opts.map((o) => o.id)).toEqual(['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-velho']);
    expect(opts.at(-1)!.note).toBe('não listado');
    expect(agyModelSlug({ model: 'gemini-pro-orchestrator', effort: 'high' })).toBe('gemini-pro-orchestrator');
    expect(agyModelSlug({ model: 'gemini-4-neon', effort: 'medium' })).toBe('gemini-4-neon-low');
    expect(snaps.length).toBeGreaterThan(0);
  });

  it('Codex sem rede: tenta de novo, cai no catálogo embutido (--bundled) e não marca nada como removido', async () => {
    const calls: string[] = [];
    const first = service();
    await first.svc.sync('codex');
    const { svc } = service({ calls, fake: { 'codex --version': ok('codex-cli 0.177.4'), 'codex debug models': { exitCode: 1, stderr: 'network error' }, 'codex debug models --bundled': ok(JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }] })) } });
    const s = await svc.sync('codex');
    expect(calls.filter((c) => c === 'codex debug models')).toHaveLength(2);
    expect(s.providers.codex.sync).toMatchObject({ state: 'offline', message: expect.stringContaining('embutido') });
    expect(s.providers.codex.models.some((m) => m.status === 'removed')).toBe(false);
    expect(s.providers.codex.sync.lastOkAt).not.toBeNull();
  });

  it('Antigravity sem login ou com saída estranha: mantém o último catálogo e explica', async () => {
    await service().svc.sync('antigravity');
    const noLogin = service({ auth: () => 'missing', fake: { 'agy --version': ok('1.5.31'), 'agy models': { exitCode: 1, stderr: 'Error: not signed in' } } });
    const s = await noLogin.svc.sync('antigravity');
    expect(s.providers.antigravity.sync).toMatchObject({ state: 'error', message: expect.stringContaining('login') });
    expect(s.providers.antigravity.models.length).toBeGreaterThan(0);
    const odd = await service({ fake: { 'agy --version': ok('1.5.31'), 'agy models': ok('formato novo sem tabs') } }).svc.sync('antigravity');
    expect(odd.providers.antigravity.sync.state).toBe('error');
  });

  it('CLI ausente e consulta de rede desligada', async () => {
    const { svc } = service({ locate: (p) => (p === 'claude' ? null : `/bin/${p}`), networkEnabled: () => false });
    const s = await svc.sync();
    expect(s.providers.claude).toMatchObject({ installed: false, installedVersion: null });
    expect(s.providers.claude.models.length).toBeGreaterThan(0); // lista da documentação continua útil
    expect(s.providers.codex.latestSource).toContain('desligada');
  });

  it('novos modelos na 2ª sincronização viram evento (chat/notificação) e o modelo escolhido não muda', async () => {
    const a = service({ fake: { 'codex --version': ok('codex-cli 0.177.4'), 'codex debug models': ok(JSON.stringify({ models: [{ slug: 'gpt-6.2-sol' }] })) } });
    await a.svc.sync('codex');
    const later = new Date(Date.now() + 60_000);
    const b = service({ now: () => later, orchestrator: () => ({ ...DEFAULT_ORCHESTRATOR, leadCodex: { model: 'gpt-6.2-astra', effort: 'high' } }) });
    const s = await b.svc.sync('codex');
    expect(b.events).toContainEqual({ kind: 'catalog', provider: 'codex', changes: { added: ['gpt-6.3-astra', 'gpt-reserve', 'gpt-5.6-sol'], removed: [], deprecated: ['gpt-5.6-sol'] } });
    expect(s.providers.codex.models.find((m) => m.id === 'gpt-6.3-astra')!.status).toBe('new');
    // gpt-6.2-astra não está mais no catálogo (só a semente tinha): aviso, sem troca.
    expect(s.warnings).toContainEqual(expect.objectContaining({ provider: 'codex', where: 'orquestrador', model: 'gpt-6.2-astra', kind: 'unknown' }));
  });
});

describe('ProviderService: atualização', () => {
  const upd = (extra: Fake = {}): Fake => ({ 'claude --version': ok('2.1.347 (Claude Code)'), 'claude update': ok('Claude Code is up to date (2.1.347)'), 'codex --version': ok('codex-cli 0.177.4'), 'agy --version': ok('1.5.31'), ...extra });

  it('pede confirmação; recusada, nada roda', async () => {
    const calls: string[] = [];
    const { svc, audits } = service({ calls, fake: upd(), confirm: async () => false });
    const s = await svc.update('claude');
    expect(s.providers.claude.update.state).toBe('declined');
    expect(calls).not.toContain('claude update');
    expect(audits).toContain('provider.update.declined');
  });

  it('confirmada: roda o comando oficial, revalida (Doctor), confere a versão e ressincroniza', async () => {
    const calls: string[] = [];
    const revalidate = vi.fn(async () => undefined);
    const { svc, events } = service({ calls, fake: upd(), revalidate });
    db.prepare("INSERT INTO provider_sync (provider, state, installed_version, updated_at) VALUES ('claude', 'ok', '2.1.346', 'x')").run();
    const s = await svc.update('claude');
    expect(calls).toContain('claude update');
    expect(revalidate).toHaveBeenCalledWith('claude');
    expect(s.providers.claude.update).toMatchObject({ state: 'succeeded', message: expect.stringContaining('2.1.346 para 2.1.347') });
    expect(events).toContainEqual(expect.objectContaining({ kind: 'update', provider: 'claude', ok: true }));
  });

  it('com sessão ou worker rodando: fica pendente e só roda quando o provedor fica livre (nada é interrompido)', async () => {
    let busy = true;
    const calls: string[] = [];
    const { svc } = service({ calls, fake: upd(), isBusy: () => busy });
    const s = await svc.update('claude');
    expect(s.providers.claude.update.state).toBe('pending');
    await svc.tick();
    expect(calls).not.toContain('claude update');
    busy = false;
    await svc.tick();
    expect(calls).toContain('claude update');
    expect(svc.snapshot().providers.claude.update.state).toBe('succeeded');
  });

  it('falha do comando é relatada com código, sem esconder', async () => {
    const { svc } = service({ fake: upd({ 'agy update': { exitCode: 3, stderr: 'update.lock exists' } }) });
    const s = await svc.update('antigravity');
    expect(s.providers.antigravity.update).toMatchObject({ state: 'failed', message: expect.stringContaining('código 3') });
  });

  it('Atualizar todos: uma confirmação só, um de cada vez', async () => {
    const calls: string[] = [];
    const confirm = vi.fn(async () => true);
    const { svc } = service({ calls, confirm, fake: upd({ 'codex update': ok('ok'), 'agy update': ok('ok') }) });
    await svc.updateAll();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(calls.filter((c) => c.endsWith(' update'))).toEqual(['claude update', 'codex update', 'agy update']);
  });

  it('automática (opcional): só com versão nova conhecida e sem pedir confirmação', async () => {
    const calls: string[] = [];
    const confirm = vi.fn(async () => true);
    const fake = upd({ 'claude --version': ok('2.1.346 (Claude Code)') });
    const { svc } = service({ calls, confirm, autoUpdate: () => true, fake });
    await svc.sync('claude');
    await vi.waitFor(() => expect(calls).toContain('claude update'));
    expect(confirm).not.toHaveBeenCalled();
    calls.length = 0;
    await service({ calls, autoUpdate: () => true, fake: upd() }).svc.sync('antigravity');
    expect(calls).not.toContain('agy update'); // sem versão publicada conhecida: o próprio agy se atualiza
  });

  it('comando por tipo de instalação do Codex: npm, Homebrew ou o próprio codex update', () => {
    const tools = { locateTool: (t: 'npm' | 'brew') => `/opt/homebrew/bin/${t}` };
    expect(updateCommand('codex', '/opt/homebrew/bin/codex', { ...tools, realpath: () => '/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js' })).toMatchObject({ args: ['install', '-g', '@openai/codex@latest'], display: 'npm install -g @openai/codex@latest' });
    expect(updateCommand('codex', '/opt/homebrew/bin/codex', { ...tools, realpath: () => '/opt/homebrew/Caskroom/codex/0.175.0/codex' })).toMatchObject({ args: ['upgrade', '--cask', 'codex'] });
    expect(updateCommand('codex', '/usr/local/bin/codex', { ...tools, realpath: (p) => p })).toMatchObject({ args: ['update'] });
    expect(updateCommand('codex', 'C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd', { ...tools, realpath: () => 'C:\\Users\\a\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\bin\\codex.js' })).toMatchObject({ args: ['install', '-g', '@openai/codex@latest'] });
    expect(updateCommand('codex', '/x/codex', { locateTool: () => null, realpath: () => '/x/node_modules/@openai/codex/bin/codex.js' })).toBeNull();
    expect(updateCommand('claude', '/x/claude', { ...tools, realpath: (p) => p })).toMatchObject({ args: ['update'] });
    expect(updateCommand('antigravity', '/x/agy', { ...tools, realpath: (p) => p })).toMatchObject({ args: ['update'], display: 'agy update' });
  });
});

describe('configurações e modelos escolhidos', () => {
  it('configurações antigas continuam válidas; modelo novo do catálogo é aceito; ID perigoso não', () => {
    expect(OrchestratorSettingsSchema.safeParse(DEFAULT_ORCHESTRATOR).success).toBe(true);
    expect(OrchestratorSettingsSchema.safeParse({ ...DEFAULT_ORCHESTRATOR, leadCodex: { model: 'gpt-6.3-astra', effort: 'high' } }).success).toBe(true);
    expect(OrchestratorSettingsSchema.safeParse({ ...DEFAULT_ORCHESTRATOR, leadClaude: { model: 'opus', effort: 'high' } }).success).toBe(true);
    for (const bad of ['', 'A', 'gpt 6', 'x;rm', '$(id)', 'a'.repeat(70), '../x']) {
      expect(OrchestratorSettingsSchema.safeParse({ ...DEFAULT_ORCHESTRATOR, leadCodex: { model: bad, effort: 'high' } }).success, bad).toBe(false);
    }
    expect(SETTINGS_SCHEMA.notifications.parse({ agentFailed: true, installDone: true, usageHigh: true })).toMatchObject({ providers: true });
    expect(DEFAULT_SETTINGS.providers).toEqual({ autoUpdate: false });
  });

  it('avisos de modelo removido/descontinuado e "usar substituto" só por ação explícita', async () => {
    const { svc } = service();
    await svc.sync('codex');
    const o = { ...DEFAULT_ORCHESTRATOR, roster: { ...DEFAULT_ORCHESTRATOR.roster, rotina: { ...DEFAULT_ORCHESTRATOR.roster.rotina, codex: { model: 'gpt-5.6-sol', effort: 'medium' as const } } } };
    const w = modelWarnings(o, svc.snapshot().providers).find((x) => x.model === 'gpt-5.6-sol')!;
    expect(w).toMatchObject({ kind: 'deprecated', replacement: 'gpt-6.2-sol', where: 'worker rotina' });
    const next = applyReplacement(o, w, w.replacement!);
    expect(next.roster.rotina.codex).toEqual({ model: 'gpt-6.2-sol', effort: 'medium' });
    expect(next.roster.complexa).toEqual(o.roster.complexa);
    // Sem catálogo válido não há aviso (nunca sincronizado).
    const fresh = openDatabase(':memory:'); migrate(fresh);
    expect(modelWarnings(o, new ProviderService({ ...({} as ProviderServiceDeps), repo: new ModelCatalogRepository(fresh), auth: () => 'ok', autoUpdate: () => false, orchestrator: () => o } as ProviderServiceDeps).snapshot().providers)).toEqual([]);
    fresh.close();
  });

  it('Eco e níveis: modelo fora da semente conta como forte; aliases do Claude ficam na família', () => {
    expect(codexRank({ model: 'gpt-6.3-astra', effort: 'low' })).toBeGreaterThan(codexRank({ model: 'gpt-6.2-astra', effort: 'max' }));
    expect(claudeRank({ model: 'haiku', effort: 'low' })).toBe(claudeRank({ model: 'claude-haiku-5-5', effort: 'low' }));
    const o = { ...DEFAULT_ORCHESTRATOR, eco: true, roster: { ...DEFAULT_ORCHESTRATOR.roster, trivial: { ...DEFAULT_ORCHESTRATOR.roster.trivial, codex: { model: 'gpt-6.3-astra', effort: 'low' as const } } } };
    expect(resolveSpend(o).roster.trivial.codex.model).toBe('gpt-6-luna');
  });

  afterEach(() => registerAgyEfforts({}));
});

describe('statusline: modelo da sessão para o catálogo do Claude', () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'devfusion-models-')); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('grava só id e nome do modelo em arquivo separado; o de uso continua só com rate_limits', () => {
    const script = join(dir, 's.cjs'); writeFileSync(script, STATUSLINE_SCRIPT);
    const out = join(dir, 'claude-rate-limits.json');
    execFileSync(process.execPath, [script, out], { input: JSON.stringify({ cwd: '/segredo', model: { id: 'claude-opus-9-1', display_name: 'Opus 9.1' }, rate_limits: { five_hour: { used_percentage: 1 } } }) });
    const model = JSON.parse(readFileSync(join(dir, 'claude-model.json'), 'utf8'));
    expect(Object.keys(model).sort()).toEqual(['display_name', 'id', 'receivedAt']);
    expect(model).toMatchObject({ id: 'claude-opus-9-1', display_name: 'Opus 9.1' });
    expect(Object.keys(JSON.parse(readFileSync(out, 'utf8'))).sort()).toEqual(['rate_limits', 'receivedAt']);
    expect(new ClaudeStatuslineBridge(dir, () => null).lastModel()).toEqual({ id: 'claude-opus-9-1', label: 'Opus 9.1' });
    execFileSync(process.execPath, [script, out], { input: JSON.stringify({ model: { id: 'x; rm -rf /' } }) });
    expect(JSON.parse(readFileSync(join(dir, 'claude-model.json'), 'utf8')).id).toBe('claude-opus-9-1');
  });
});

export type { OrchAgentId };

describe('migração 8: escolhas salvas do Claude passam para 5.6', () => {
  it('troca só os slots do Claude, mantém o esforço e não mexe no Antigravity', () => {
    const db = openDatabase(':memory:');
    migrate(db, MIGRATIONS.filter((m) => m.version <= 7));
    const slot = (model: string, effort: string) => ({ model, effort });
    const saved = { leadClaude: slot('claude-opus-5-5', 'high'), roster: { trivial: { claude: slot('claude-sonnet-5-5', 'low'), antigravity: slot('claude-sonnet-5-5', 'low') } } };
    db.prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)').run('orchestrator', JSON.stringify(saved), 'x');
    migrate(db);
    const after = JSON.parse((db.prepare("SELECT value_json AS value FROM settings WHERE key = 'orchestrator'").get() as { value: string }).value) as typeof saved;
    expect(after.leadClaude).toEqual(slot('claude-opus-5-6', 'high'));
    expect(after.roster.trivial.claude).toEqual(slot('claude-sonnet-5-6', 'low'));
    expect(after.roster.trivial.antigravity).toEqual(slot('claude-sonnet-5-5', 'low'));
    db.close();
  });
});
