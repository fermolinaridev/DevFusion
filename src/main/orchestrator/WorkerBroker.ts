import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, watch, writeFileSync, type FSWatcher } from 'node:fs';
import { join } from 'node:path';
import { ORCH_TIERS } from '@shared/orchestrator';

/**
 * Pedidos de worker do Antigravity como orquestrador. O terminal do Antigravity roda isolado (no Windows,
 * com permissões restritas: o Git Bash não abre e nada fora da pasta do projeto pode ser gravado), então
 * o orquestrador não dispara os workers direto. O script de pedido (gerado pelo DevFusion) grava o pedido
 * numa pasta liberada com `--add-dir` e espera a resposta; o DevFusion valida o pedido e roda o mesmo
 * script de worker que Claude e Codex usam. Só aceita: provedor (codex | antigravity), classe do roster,
 * pasta existente e texto da tarefa. Nunca executa outra coisa.
 *
 * Arquivos de um pedido `<id>`: `.provider`, `.tier`, `.dir`, `.task`, e por último `.ready`.
 * Resposta: `.out` (texto para o orquestrador) e, por último, `.code` (código de saída).
 */
export interface WorkerBrokerDeps {
  /** Pasta dos pedidos (liberada ao Antigravity com `--add-dir`). */
  requestsDir: string;
  /** `sh` usado para rodar os scripts dos workers (no Windows, o do Git for Windows). */
  shPath: () => string | null;
  scripts: { codex: string; antigravity: string };
  env: () => NodeJS.ProcessEnv;
  log?: { info: (m: string, meta?: unknown) => void; warn: (m: string, meta?: unknown) => void };
}

const ID = /^r-[A-Za-z0-9-]{1,64}$/;
const MAX_TASK = 20_000;
const MAX_OUT = 64 * 1024;

export type BrokerRequest = { provider: 'codex' | 'antigravity'; tier: string; dir: string; task: string };

/** Valida um pedido lido dos arquivos. Devolve a mensagem de erro, ou null se puder rodar. */
export function validateRequest(r: { provider: string; tier: string; dir: string; task: string }): string | null {
  if (r.provider !== 'codex' && r.provider !== 'antigravity') return `provedor inválido '${r.provider.slice(0, 40)}' (use codex ou antigravity)`;
  if (!(ORCH_TIERS as readonly string[]).includes(r.tier)) return `classe inválida '${r.tier.slice(0, 40)}' (use trivial, rotina, complexa ou critica)`;
  if (!r.task.trim()) return 'tarefa vazia';
  if (r.task.length > MAX_TASK) return `tarefa longa demais (máximo ${MAX_TASK} caracteres)`;
  try { if (!statSync(r.dir).isDirectory()) return `não é uma pasta: ${r.dir}`; } catch { return `a pasta não existe: ${r.dir}`; }
  return null;
}

export class WorkerBroker {
  private watcher: FSWatcher | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly running = new Map<string, ChildProcess>();
  private active = false;

  constructor(private readonly d: WorkerBrokerDeps) {}

  /** Nova sessão do orquestrador Antigravity: limpa pedidos antigos e começa a atender. */
  begin(): void {
    this.end();
    rmSync(this.d.requestsDir, { recursive: true, force: true });
    mkdirSync(this.d.requestsDir, { recursive: true });
    this.active = true;
    try { this.watcher = watch(this.d.requestsDir, () => this.scan()); } catch { this.watcher = null; }
    this.timer = setInterval(() => this.scan(), 1000);
    this.timer.unref();
  }

  /** Orquestrador encerrou: para de atender e responde os pedidos que ficaram esperando. */
  end(): void {
    this.active = false;
    this.watcher?.close(); this.watcher = null;
    if (this.timer) clearInterval(this.timer); this.timer = null;
    for (const [id, child] of this.running) { try { child.kill(); } catch { /* já encerrado */ } this.reply(id, 130, 'DevFusion: o orquestrador foi encerrado.'); }
    this.running.clear();
  }

  /** Pedidos em andamento (para testes e diagnóstico). */
  pending(): number { return this.running.size; }

  scan(): void {
    if (!this.active) return;
    let names: string[] = [];
    try { names = readdirSync(this.d.requestsDir); } catch { return; }
    for (const n of names) {
      if (!n.endsWith('.ready')) continue;
      const id = n.slice(0, -'.ready'.length);
      if (!ID.test(id)) continue;
      // Marca como recebido antes de qualquer outra coisa: o mesmo pedido nunca roda duas vezes.
      try { renameSync(join(this.d.requestsDir, n), join(this.d.requestsDir, `${id}.taken`)); } catch { continue; }
      this.handle(id);
    }
  }

  private read(id: string, ext: string): string {
    try { return readFileSync(join(this.d.requestsDir, `${id}.${ext}`), 'utf8').replace(/^﻿/, ''); } catch { return ''; }
  }

  private handle(id: string): void {
    const req = { provider: this.read(id, 'provider').trim(), tier: this.read(id, 'tier').trim(), dir: this.read(id, 'dir').trim(), task: this.read(id, 'task') };
    const error = validateRequest(req);
    if (error) { this.reply(id, 2, `DevFusion: pedido recusado: ${error}.`); return; }
    const sh = this.d.shPath();
    if (!sh) { this.reply(id, 2, 'DevFusion: o Git for Windows (sh) não foi encontrado pelo System Doctor.'); return; }
    const provider = req.provider as BrokerRequest['provider'];
    this.d.log?.info('Orquestrador Antigravity: pedido de worker', { id, provider, tier: req.tier });
    let out = '';
    const append = (b: Buffer) => { if (out.length < MAX_OUT) out += b.toString('utf8'); };
    const child = spawn(sh, [this.d.scripts[provider], req.tier, req.dir, req.task], { env: this.d.env(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.running.set(id, child);
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.on('error', (e) => { this.running.delete(id); this.reply(id, 2, `DevFusion: não foi possível iniciar o worker (${e.message}).`); });
    child.on('close', (code) => {
      if (!this.running.delete(id)) return;
      this.reply(id, code ?? 1, out.trim());
    });
  }

  private reply(id: string, code: number, text: string): void {
    try {
      if (!existsSync(this.d.requestsDir)) return;
      writeFileSync(join(this.d.requestsDir, `${id}.out`), text.slice(0, MAX_OUT));
      writeFileSync(join(this.d.requestsDir, `${id}.code`), String(code));
    } catch (e) { this.d.log?.warn('Orquestrador Antigravity: falha ao responder pedido', { id, error: (e as Error).message }); }
  }
}
