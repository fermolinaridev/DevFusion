import { expect, test } from '@playwright/test';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeToolDir, SPECS } from '../helpers/fakeTools';
import { launch, passOnboarding, stubConfirmDialog } from './launch';

let dir: string; let tools: FakeToolDir;
test.beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'devfusion-e2e-')); tools = new FakeToolDir(); });
test.afterEach(() => { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); tools.cleanup(); });

const CODEX_MODELS = JSON.stringify({ models: [
  { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }, { effort: 'high' }] },
  { slug: 'gpt-6.2-sol', display_name: 'GPT-6.2-Sol', visibility: 'list', supported_reasoning_levels: [{ effort: 'low' }] },
  { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
] });
const AGY_MODELS = 'Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-low\tGemini 4 Neon (Low)\ngemini-5-flux-medium\tGemini 5 Flux (Medium)\n';

test('Modelos e provedores: catálogo das CLIs, nova versão, seletores dinâmicos, atualização com confirmação', async () => {
  test.skip(process.platform === 'win32', 'CLIs falsas dos E2E ainda não validadas no Windows');
  tools.add('git', SPECS.git());
  tools.add('claude', { ...SPECS.claude(true), update: { stdout: 'Successfully updated\n', create: { claude: { ...SPECS.claude(true), '--version': { stdout: '2.1.400 (Claude Code)\n' } } } } });
  tools.add('codex', { ...SPECS.codex(true), 'debug models': { stdout: CODEX_MODELS }, update: { stdout: 'ok\n' } });
  tools.add('agy', { ...SPECS.agy(true), models: { stdout: AGY_MODELS } });
  // Registro npm simulado (porta local): Claude tem versão nova; Codex não.
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(req.url?.includes('claude-code') ? { latest: '2.1.400', stable: '2.1.390' } : { latest: '0.169.0' }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    const { app, page } = await launch(dir, { toolDir: tools.dir, extraEnv: { DEVFUSION_NPM_REGISTRY: `http://127.0.0.1:${(server.address() as AddressInfo).port}` } });
    await passOnboarding(page);
    await page.getByRole('button', { name: 'Configurações' }).click();
    const claude = page.getByTestId('provider-claude');
    await expect(claude).toContainText('versão 2.1.329');
    await expect(page.getByTestId('provider-claude-latest')).toContainText('2.1.400');
    await expect(page.getByTestId('provider-claude-latest')).toContainText('nova versão');
    await expect(page.getByTestId('provider-codex-sync')).toContainText('sincronizado');
    await expect(page.getByTestId('provider-codex-sync')).toContainText('codex debug models');
    await expect(page.getByTestId('provider-antigravity-latest')).toContainText('não informada');
    await page.getByTestId('provider-codex-toggle').click();
    await expect(page.getByTestId('provider-codex-models')).toContainText('gpt-6.3-astra');
    await expect(page.getByTestId('provider-codex-models')).not.toContainText('gpt-reserve');
    await page.getByTestId('provider-antigravity-toggle').click();
    await expect(page.getByTestId('provider-antigravity-models')).toContainText('gemini-5-flux');

    // Seletores do Dev Orchestrator: modelos do catálogo; o modelo salvo continua aparecendo, marcado.
    const lead = page.getByTestId('orch-lead-codex-model');
    await expect(lead.locator('option[value="gpt-6.3-astra"]')).toHaveCount(1);
    await expect(lead).toHaveValue('gpt-6.2-astra');
    await expect(lead.locator('option[value="gpt-6.2-astra"]')).toHaveText(/não listado/);
    // O modelo escolhido nunca é trocado sozinho: só um aviso.
    await expect(page.getByTestId('models-warnings')).toContainText('gpt-6.2-astra');
    await lead.selectOption('gpt-6.3-astra');
    await expect(lead).toHaveValue('gpt-6.3-astra');
    await expect(page.getByTestId('orch-lead-antigravity-model').locator('option[value="gemini-5-flux"]')).toHaveCount(1);

    // Atualizar recusado: nada roda.
    await stubConfirmDialog(app, 0);
    await page.getByTestId('provider-claude-update').click();
    await expect(page.getByTestId('provider-claude-update-status')).toContainText('cancelado');
    await expect(claude).toContainText('versão 2.1.329');
    // Confirmado: roda `claude update`, revalida e mostra a versão nova.
    await stubConfirmDialog(app, 1);
    await page.getByTestId('provider-claude-update').click();
    await expect(page.getByTestId('provider-claude-update-status')).toContainText('2.1.329 para 2.1.400');
    await expect(claude).toContainText('versão 2.1.400');
    await expect(page.getByTestId('provider-claude-latest')).not.toContainText('nova versão');

    // Atualização automática: ligar pede confirmação; recusada, fica desligada.
    await stubConfirmDialog(app, 0);
    await page.getByTestId('providers-auto-update').click();
    await expect(page.getByTestId('providers-auto-update')).not.toBeChecked();
    await app.close();
  } finally {
    server.close();
  }
});

test('Modelos e provedores sem CLIs e sem rede: nada inventado, lista da documentação do Claude', async () => {
  const { app, page } = await launch(dir, { toolDir: tools.dir, extraEnv: { DEVFUSION_NPM_REGISTRY: 'http://127.0.0.1:9' } });
  await passOnboarding(page);
  await page.getByRole('button', { name: 'Configurações' }).click();
  await expect(page.getByTestId('provider-codex')).toContainText('não instalada');
  await expect(page.getByTestId('provider-codex-sync')).toContainText('CLI não encontrada');
  await expect(page.getByTestId('provider-codex-update')).toBeDisabled();
  await page.getByTestId('provider-claude-toggle').click();
  await expect(page.getByTestId('provider-claude-models')).toContainText('documentação oficial');
  await expect(page.getByTestId('provider-claude-latest')).toContainText('indisponível');
  await app.close();
});
