import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeToolDir, SPECS } from '../helpers/fakeTools';
import { launch, passOnboarding, stubOpenDialog } from './launch';

let dir: string; let tools: FakeToolDir; let ws: string;
test.beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'devfusion-e2e-'));
  tools = new FakeToolDir();
  ws = join(mkdtempSync(join(tmpdir(), 'devfusion-ws-')), 'projeto agy');
  mkdirSync(ws);
});
test.afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  tools.cleanup();
  rmSync(join(ws, '..'), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
});

const termText = (page: Page, agent: string) => page.locator(`[data-testid="terminal-${agent}"] .xterm-rows`);

// Roda também no Windows: nada aqui depende das CLIs falsas.
test('Antigravity na interface: agentes visíveis (1 a 3), Dev Orchestrator, uso sem números inventados e caminho configurável', async () => {
  let { app, page } = await launch(dir, { toolDir: tools.dir });
  await passOnboarding(page);
  await expect(page.getByTestId('agents-summary')).toHaveText(/de 3 prontos|verificando/);
  // Padrão preserva o layout anterior: Claude Code e Codex.
  await expect(page.getByTestId('agent-pane-claude')).toBeVisible();
  await expect(page.getByTestId('agent-pane-codex')).toBeVisible();
  await expect(page.getByTestId('agent-pane-antigravity')).toHaveCount(0);

  await page.getByTestId('visible-antigravity').click();
  await expect(page.getByTestId('agent-pane-antigravity')).toBeVisible();
  await expect(page.getByTestId('agent-pane-antigravity')).toContainText('Google Antigravity');
  await expect(page.getByTestId('agent-status-antigravity')).toHaveText(/não instalado|verificando/);
  const boxes = await Promise.all(['claude', 'codex', 'antigravity'].map(async (a) => (await page.getByTestId(`agent-pane-${a}`).boundingBox())!));
  expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x);
  expect(boxes[1]!.x).toBeLessThan(boxes[2]!.x);
  if (process.env['DEVFUSION_SHOT']) await page.screenshot({ path: process.env['DEVFUSION_SHOT'] });

  // Só o Antigravity: os outros somem; o último não pode ser escondido.
  await page.getByTestId('visible-claude').click();
  await page.getByTestId('visible-codex').click();
  await expect(page.getByTestId('agent-pane-claude')).toHaveCount(0);
  await expect(page.getByTestId('agent-pane-codex')).toHaveCount(0);
  await expect(page.getByTestId('visible-antigravity')).toBeDisabled();
  // Antigravity + Codex.
  await page.getByTestId('visible-codex').click();
  await expect(page.getByTestId('agent-pane-codex')).toBeVisible();

  // Dev Orchestrator: o Antigravity pode ser o orquestrador e tem a própria coluna de workers.
  await page.getByTestId('mode-orchestrator').click();
  await expect(page.getByTestId('orchestrator-lead').locator('option')).toHaveCount(3);
  await expect(page.getByTestId('workers-antigravity')).toBeVisible();
  await expect(page.getByTestId('spend-row-trivial')).toContainText('Gemini 4 Hydrogen');
  await page.getByTestId('orchestrator-lead').selectOption('antigravity');
  await expect(page.getByTestId('orchestrator-pane')).toContainText('Orquestrador · Google Antigravity');
  await expect(page.getByTestId('orchestrator-model')).toContainText('Gemini 4 Neon');
  await expect(page.getByTestId('workers-claude')).toContainText('workers do Claude ficam desligados');
  // Quatro telas: Claude | orquestrador | Codex | Antigravity, lado a lado.
  await page.getByTestId('orch-columns-4').click();
  await expect(page.getByTestId('orch-columns-4')).toHaveAttribute('aria-checked', 'true');
  const cols = await Promise.all(['workers-claude', 'orchestrator-pane', 'workers-codex', 'workers-antigravity'].map(async (id) => (await page.getByTestId(id).boundingBox())!));
  for (let i = 1; i < cols.length; i++) expect(cols[i - 1]!.x).toBeLessThan(cols[i]!.x);
  expect(Math.abs(cols[2]!.y - cols[3]!.y)).toBeLessThan(2);
  await page.getByTestId('orch-columns-3').click();
  // Três telas: Codex e Antigravity dividem a coluna da direita.
  await expect.poll(async () => (await page.getByTestId('workers-antigravity').boundingBox())!.y).toBeGreaterThan((await page.getByTestId('workers-codex').boundingBox())!.y);
  await page.getByTestId('orchestrator-lead').selectOption('claude');
  await page.getByTestId('mode-direct').click();

  await page.getByRole('button', { name: 'Uso dos planos' }).click();
  // Sem o `agy` instalado: indisponível, sem números.
  await expect(page.getByTestId('usage-antigravity')).toHaveAttribute('data-status', 'unavailable');
  await expect(page.getByTestId('usage-antigravity-note')).toContainText('não encontrado');
  await expect(page.getByTestId('usage-antigravity').locator('[role="progressbar"]')).toHaveCount(0);
  await expect(page.getByTestId('usage-antigravity-open')).toBeDisabled();

  await page.getByRole('button', { name: 'Configurações' }).click();
  const custom = process.platform === 'win32' ? 'C:\\Users\\Fulano de Tal\\AppData\\Local\\agy\\bin\\agy.exe' : '/Users/fulano de tal/.local/bin/agy';
  await page.getByTestId('cli-path-antigravity').fill(custom);
  await page.getByTestId('cli-path-antigravity-save').click();
  await expect.poll(async () => page.evaluate(async () => { const r = await window.devfusion.settings.getAll(); return r.ok ? r.data.cliPaths.antigravity : null; })).toBe(custom);
  await app.close();

  // Reabrir mantém a escolha de agentes e o caminho.
  ({ app, page } = await launch(dir, { toolDir: tools.dir }));
  await passOnboarding(page);
  await expect(page.getByTestId('agent-pane-antigravity')).toBeVisible();
  await expect(page.getByTestId('agent-pane-codex')).toBeVisible();
  await expect(page.getByTestId('agent-pane-claude')).toHaveCount(0);
  await app.close();
});

test.describe('com CLIs falsas', () => {
  test.skip(process.platform === 'win32', 'CLIs falsas dos E2E ainda não validadas no Windows');

  test('Doctor: ausente é opcional com instaladores oficiais só como instrução', async () => {
    const { app, page } = await launch(dir, { toolDir: tools.dir });
    await expect(page.getByTestId('check-antigravity')).toHaveAttribute('data-state', 'optional');
    await page.getByTestId('install-antigravity').click();
    await expect(page.getByTestId('method-antigravity-script-posix')).toContainText('curl -fsSL https://antigravity.google/cli/install.sh | bash');
    await expect(page.getByTestId('run-antigravity-script-posix')).toHaveCount(0);
    await app.close();
  });

  test('três agentes ao mesmo tempo, encaminhamento escolhido pelo usuário e "todos os abertos" no chat', async () => {
    tools.add('git', SPECS.git());
    tools.add('claude', SPECS.interactiveAgent('claude'));
    tools.add('codex', SPECS.interactiveAgent('codex'));
    tools.add('agy', SPECS.interactiveAgent('antigravity'));
    const { app, page } = await launch(dir, { toolDir: tools.dir });
    await expect(page.getByTestId('check-antigravity')).toHaveAttribute('data-state', 'ok');
    await expect(page.getByTestId('check-antigravity-auth')).toHaveAttribute('data-state', 'ok');
    await passOnboarding(page);
    await expect(page.getByTestId('agents-summary')).toHaveText('Agentes: 3 de 3 prontos');
    await page.getByTestId('visible-antigravity').click();
    await stubOpenDialog(app, ws);
    await page.getByTestId('workspace-choose').click();
    for (const a of ['claude', 'codex', 'antigravity']) await page.getByTestId(`start-${a}`).click();
    for (const a of ['claude', 'codex', 'antigravity']) await expect(page.getByTestId(`agent-status-${a}`)).toHaveText('sessão ativa');
    await expect(termText(page, 'antigravity')).toContainText('antigravity falso');
    await expect(page.getByTestId('status-sessions')).toHaveText('Sessões ativas: 3');

    // Chat para todos os abertos: colado (sem Enter) nos três terminais.
    await page.getByTestId('chat-target').selectOption('all');
    await page.getByTestId('chat-input').fill('mensagem para todos');
    await page.getByTestId('chat-send').click();
    await expect(page.getByTestId('chat-feedback')).toContainText('Google Antigravity');
    for (const a of ['claude', 'codex', 'antigravity']) await expect(termText(page, a)).toContainText('mensagem para todos');
    for (const a of ['claude', 'codex', 'antigravity']) await expect(termText(page, a)).not.toContainText('eco: mensagem para todos');

    // Encaminhar do Antigravity: o destino é escolhido no seletor.
    await expect(page.getByTestId('forward-target-antigravity').locator('option')).toHaveCount(2);
    await page.getByTestId('forward-target-antigravity').selectOption('codex');
    await expect(page.getByTestId('forward-target-antigravity')).toHaveValue('codex');

    await page.getByTestId('stop-all').click();
    for (const a of ['claude', 'codex', 'antigravity']) await expect(page.getByTestId(`agent-status-${a}`)).toHaveText(/sessão encerrada/, { timeout: 15_000 });
    await app.close();
  });

  test('login do Antigravity pelo comando oficial e revalidação da conta', async () => {
    tools.add('agy', SPECS.interactiveAgent('antigravity', { loggedIn: false }));
    const { app, page } = await launch(dir, { toolDir: tools.dir });
    await expect(page.getByTestId('check-antigravity-auth')).toHaveAttribute('data-state', 'unauthenticated');
    await page.getByTestId('login-antigravity').click();
    await expect(page.getByTestId('login-dialog')).toContainText('agy login');
    await expect(page.getByTestId('login-dialog-note')).toContainText('conta Google');
    await page.keyboard.press('Escape');
    await passOnboarding(page);
    await page.getByTestId('visible-antigravity').click();
    await page.getByTestId('login-start-antigravity').click();
    await expect(termText(page, 'antigravity')).toContainText('Login successful');
    await page.getByRole('button', { name: 'System Doctor', exact: true }).click(); // não o "Abrir System Doctor" do aviso
    await expect(page.getByTestId('check-antigravity-auth')).toHaveAttribute('data-state', 'ok', { timeout: 15_000 });
    await app.close();
  });
});
