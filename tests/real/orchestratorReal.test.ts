/**
 * Teste REAL do Dev Orchestrator: Claude Code, Codex e Google Antigravity de verdade, com as contas do usuário.
 * ENVIA PROMPTS (consome um pouco da cota): só roda com DEVFUSION_REAL_TESTS=1 e DEVFUSION_REAL_PROMPTS=1.
 * Usa exatamente os argumentos que o DevFusion gera; o líder roda em `-p` com Sonnet/esforço baixo para
 * gastar pouco (o mecanismo é o mesmo do Opus 5.5 no terminal).
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ORCHESTRATOR, type OrchestratorSettings } from '../../src/shared/orchestrator';
import { agyLeadArgs, claudeLeadArgs, orchestratorPaths, prepareOrchestrator } from '../../src/main/orchestrator/DevOrchestrator';
import { WorkerMonitor } from '../../src/main/orchestrator/WorkerMonitor';
import { WorkerBroker } from '../../src/main/orchestrator/WorkerBroker';
import { PlatformDetector } from '../../src/main/system/PlatformDetector';

const enabled = process.env['DEVFUSION_REAL_PROMPTS'] === '1';
/** Com DEVFUSION_REAL_AIMEM=1 o líder roda por `ai-memory run`, como no app com a memória ligada. */
const withAiMemory = process.env['DEVFUSION_REAL_AIMEM'] === '1';
const detector = process.platform === 'win32' ? new PlatformDetector() : new PlatformDetector({ env: { HOME: process.env['HOME'], USER: process.env['USER'], PATH: '/usr/bin:/bin', LANG: process.env['LANG'] } });

describe.skipIf(!enabled)('Dev Orchestrator com CLIs reais (envia prompts)', () => {
  it('o líder Claude dispara um subagente do roster e um worker do Codex; o DevFusion observa os dois', async () => {
    const claude = detector.locate('claude').found?.path;
    const codex = detector.locate('codex').found?.path;
    expect(claude && codex).toBeTruthy();
    const aiMemory = withAiMemory ? detector.locate('ai-memory').found?.path ?? null : null;
    if (withAiMemory) expect(aiMemory).toBeTruthy();
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'devfusion-orch-real-')));
    const ws = join(root, 'proj');
    execFileSync('git', ['init', '-q', ws]);
    writeFileSync(join(ws, 'calc.py'), 'def soma(a, b):\n    return a - b\n');
    execFileSync('git', ['-C', ws, 'add', '.']);
    execFileSync('git', ['-C', ws, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'calc']);
    const settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR, leadClaude: { model: 'claude-sonnet-5-5', effort: 'low' } };
    const ctx = { settings, ...orchestratorPaths(join(root, 'userData')), workspacePath: ws, codexPath: codex!, aiMemoryPath: aiMemory, shPath: detector.locateSh() };
    prepareOrchestrator(ctx);
    const monitor = new WorkerMonitor({ eventsDir: ctx.eventsDir, emit: () => undefined, shorten: (p) => p });
    monitor.begin('claude', settings);
    const prompt = [
      `Duas tarefas triviais, na pasta ${ws}:`,
      '1) Delegue ao subagente claude-trivial: corrigir o bug da função soma em calc.py (deve somar).',
      `2) Dispare um worker do Codex da classe trivial com a tarefa: "Leia calc.py e diga em uma linha o que a função soma faz. Não altere arquivos."`,
      'Rode as duas e, no fim, responda só PRONTO.',
    ].join('\n');
    const args = ['-p', prompt, ...claudeLeadArgs(ctx, null), '--permission-mode', 'acceptEdits', '--allowedTools', 'Bash(sh:*)', 'Read', 'Edit'];
    const out = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
      const [bin, argv] = aiMemory ? [aiMemory, ['run', '--no-exit-prompt', '--executable', claude!, 'claude', ...args]] : [claude!, args];
      const p = spawn(bin, argv, { cwd: ws, env: detector.childEnv(), stdio: ['ignore', 'pipe', 'inherit'] });
      let stdout = ''; p.stdout.on('data', (d) => { stdout += d; });
      p.on('exit', (code) => resolve({ code, stdout }));
    });
    const snap = monitor.refresh();
    monitor.dispose();
    console.log('saída do líder:', out.stdout.trim().slice(-300));
    console.log('workers:', JSON.stringify(snap.workers.map((w) => ({ provider: w.provider, name: w.name, model: w.model, effort: w.effort, status: w.status, task: w.task.slice(0, 80), output: (w.output ?? '').slice(0, 120) })), null, 2));
    expect(out.code).toBe(0);
    const cw = snap.workers.find((w) => w.provider === 'claude' && w.name === 'claude-trivial');
    expect(cw).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low', status: 'completed' });
    const xw = snap.workers.find((w) => w.provider === 'codex');
    expect(xw).toMatchObject({ tier: 'trivial', model: 'gpt-6.2-sol', effort: 'low', status: 'completed' });
    expect(readFileSync(join(ws, 'calc.py'), 'utf8')).toContain('a + b');
    // No Windows o preparo do sandbox do Codex pode segurar a pasta por um tempo: limpeza é melhor esforço.
    try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* pasta temporária */ }
  }, 600_000);
  it('Antigravity: worker real pelo script do DevFusion e orquestrador real (agente personalizado) disparando um worker', async () => {
    const agy = detector.locate('agy').found?.path;
    if (!agy) return;
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'devfusion-agy-real-')));
    const ws = join(root, 'proj');
    execFileSync('git', ['init', '-q', ws]);
    writeFileSync(join(ws, 'calc.py'), 'def soma(a, b):\n    return a - b\n');
    // Modelos leves para gastar pouco da cota (o mecanismo é o mesmo com os modelos fortes).
    const light = { model: 'gemini-4-hydrogen', effort: 'low' } as const;
    const settings: OrchestratorSettings = { ...DEFAULT_ORCHESTRATOR, leadAntigravity: light, roster: { ...DEFAULT_ORCHESTRATOR.roster, trivial: { ...DEFAULT_ORCHESTRATOR.roster.trivial, antigravity: light } } };
    // Agente do teste na pasta do projeto (local oficial `.agents/agents`), para não mexer na pasta global.
    const ctx = { settings, ...orchestratorPaths(join(root, 'userData')), workspacePath: ws, codexPath: null, agyPath: agy, aiMemoryPath: null, shPath: detector.locateSh(), agyAgentsDir: join(ws, '.agents', 'agents') };
    prepareOrchestrator(ctx);
    const monitor = new WorkerMonitor({ eventsDir: ctx.eventsDir, emit: () => undefined, shorten: (p) => p });
    monitor.begin('antigravity', settings);
    const broker = new WorkerBroker({ requestsDir: ctx.requestsDir, shPath: () => detector.locateSh(), scripts: { codex: ctx.scriptPath, antigravity: ctx.agyScriptPath }, env: () => detector.childEnv() });
    try {
      // 1) Worker direto pelo script (como o orquestrador faria).
      const sh = detector.locateSh() ?? '/bin/sh';
      const w = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
        const p = spawn(sh, [ctx.agyScriptPath, 'trivial', ws, 'Corrija a função soma em calc.py: ela deve somar. Responda só OK.'], { env: detector.childEnv(), stdio: ['ignore', 'pipe', 'inherit'] });
        let stdout = ''; p.stdout.on('data', (d) => { stdout += d; });
        p.on('exit', (code) => resolve({ code, stdout }));
      });
      console.log('worker agy:', w.stdout.trim().slice(-400));
      expect(w.code).toBe(0);
      expect(readFileSync(join(ws, 'calc.py'), 'utf8')).toContain('a + b');
      const first = monitor.refresh().workers.find((x) => x.provider === 'antigravity');
      expect(first).toMatchObject({ tier: 'trivial', model: 'gemini-4-hydrogen', effort: 'low', status: 'completed' });

      // 2) Orquestrador: mesmos argumentos do app, em -p; só o comando do script de pedido é liberado.
      //    O pedido passa pelo WorkerBroker (como no app), que roda o worker fora do terminal isolado.
      broker.begin();
      const leadArgs = agyLeadArgs(ctx);
      const allow = JSON.stringify({ permissions: { allow: ['command(regex:.*devfusion-dispatch.*)'] } });
      const prompt = `Dispare um worker do Antigravity da classe trivial na pasta ${ws.replace(/\\/g, '/')} com a tarefa: Leia calc.py e diga em uma linha o que a função soma faz. Não altere arquivos. Espere terminar e responda só PRONTO.`;
      const lead = await new Promise<{ code: number | null; stdout: string }>((resolve) => {
        const p = spawn(agy, ['-p', prompt, ...leadArgs, '--output-format', 'stream-json', '--settings', allow], { cwd: ws, env: detector.childEnv(), stdio: ['ignore', 'pipe', 'inherit'] });
        let stdout = ''; p.stdout.on('data', (d) => { stdout += d; });
        p.on('exit', (code) => resolve({ code, stdout }));
      });
      const result = lead.stdout.split('\n').filter((l) => l.includes('"event":"result"')).at(-1) ?? '';
      console.log('líder agy:', result.slice(0, 400));
      for (const l of lead.stdout.split('\n')) if (l.includes('run_command') && l.includes('"DONE"')) console.log('comando do líder:', l.slice(0, 1500));
      const workers = monitor.refresh().workers.filter((x) => x.provider === 'antigravity');
      console.log('workers:', JSON.stringify(workers.map((x) => ({ status: x.status, task: x.task.slice(0, 80), output: (x.output ?? '').slice(0, 120) })), null, 2));
      expect(lead.code).toBe(0);
      expect(workers.length).toBeGreaterThanOrEqual(2);
      expect(workers.at(-1)).toMatchObject({ status: 'completed' });
    } finally {
      broker.end();
      monitor.dispose();
      try { rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* pasta temporária */ }
    }
  }, 600_000);
});
