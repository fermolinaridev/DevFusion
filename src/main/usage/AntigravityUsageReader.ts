import { z } from 'zod';
import { windowLabel, type ProviderUsage, type UsageWindow } from '@shared/usage';
import { runCommand, type CommandRunner } from '../system/ProcessRunner';
import { clampPercent } from './CodexUsageReader';

/**
 * Uso do plano do Google Antigravity pelo comando oficial `agy usage --json` (CLI 1.5.22+). Só leitura:
 * não conversa com o modelo e não gasta cota. O formato abaixo foi conferido com a CLI 1.5.30 nesta
 * máquina (o Google descreve as colunas, não os nomes dos campos). Se o formato mudar, a validação
 * falha e o DevFusion mostra "indisponível" em vez de números inventados.
 */
const BucketSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  window: z.string(),
  remaining_fraction: z.number().min(0).max(1),
  reset_time: z.string().optional(),
});
const GroupSchema = z.object({ name: z.string(), buckets: z.array(BucketSchema) });
const EnvelopeSchema = z.object({
  status: z.string(),
  error: z.unknown().optional(),
  command: z.object({ name: z.literal('usage'), data: z.object({ groups: z.array(GroupSchema).min(1) }) }).optional(),
});

const SOURCE = 'CLI oficial do Antigravity · agy usage --json (somente leitura)';
const WINDOW_MINUTES: Record<string, number> = { weekly: 10080, '5h': 300 };

/** Nome curto do grupo de modelos (o Google separa Gemini de "Claude and GPT models"). */
function groupLabel(name: string): string {
  if (/gemini/i.test(name)) return 'Gemini';
  if (/claude|gpt/i.test(name)) return 'Claude/GPT';
  return name;
}

export function parseAntigravityUsage(stdout: string, now: Date): ProviderUsage {
  const base: ProviderUsage = { provider: 'antigravity', status: 'unavailable', windows: [], plan: null, updatedAt: null, source: SOURCE, note: null, extras: {} };
  let raw: unknown;
  try { raw = JSON.parse(stdout.trim()); } catch { return { ...base, status: 'error', note: 'O Antigravity não devolveu JSON em `agy usage --json`.' }; }
  const parsed = EnvelopeSchema.safeParse(raw);
  if (!parsed.success || parsed.data.status !== 'SUCCESS' || !parsed.data.command) {
    return { ...base, note: 'Formato de `agy usage --json` diferente do conferido. Veja a cota com /usage no terminal do Antigravity.' };
  }
  const windows: UsageWindow[] = [];
  // Gemini primeiro: é o grupo dos modelos padrão.
  const groups = [...parsed.data.command.data.groups].sort((a, b) => Number(!/gemini/i.test(a.name)) - Number(!/gemini/i.test(b.name)));
  for (const g of groups) {
    for (const b of g.buckets) {
      const minutes = WINDOW_MINUTES[b.window] ?? null;
      const resets = b.reset_time && !Number.isNaN(Date.parse(b.reset_time)) ? new Date(b.reset_time).toISOString() : null;
      windows.push({ label: `${groupLabel(g.name)} · ${windowLabel(minutes)}`, usedPercent: clampPercent((1 - b.remaining_fraction) * 100), resetsAt: resets, windowMinutes: minutes });
    }
  }
  if (windows.length === 0) return { ...base, status: 'no-data', note: 'O Antigravity não informou limites para esta conta.' };
  return { ...base, status: 'ok', windows, updatedAt: now.toISOString(), note: 'Cada grupo de modelos tem cota própria. O limite semanal do DevFusion conta o grupo mais gasto.' };
}

export interface AntigravityReaderOptions {
  agyPath: () => string | null;
  env: () => NodeJS.ProcessEnv;
  run?: CommandRunner;
  timeoutMs?: number;
  now?: () => Date;
}

export async function readAntigravityUsage(opts: AntigravityReaderOptions): Promise<ProviderUsage> {
  const base: ProviderUsage = { provider: 'antigravity', status: 'unavailable', windows: [], plan: null, updatedAt: null, source: SOURCE, note: null, extras: {} };
  const agy = opts.agyPath();
  if (!agy) return { ...base, note: 'Google Antigravity não encontrado.' };
  const r = await (opts.run ?? runCommand)(agy, ['usage', '--json'], { env: opts.env(), timeoutMs: opts.timeoutMs ?? 30_000, raw: true });
  if (r.notFound || r.spawnError) return { ...base, status: 'error', note: 'Não foi possível iniciar o Antigravity.' };
  if (r.timedOut) return { ...base, status: 'error', note: 'Tempo esgotado ao consultar o Antigravity.' };
  if (r.exitCode !== 0) {
    const text = `${r.stdout}\n${r.stderr}`;
    return /sign|login|auth/i.test(text) ? { ...base, note: 'Faça login no Antigravity para ver o uso do plano.' } : { ...base, status: 'error', note: 'O Antigravity não informou o uso do plano.' };
  }
  return parseAntigravityUsage(r.stdout, (opts.now ?? (() => new Date()))());
}
