import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeToolDir, SPECS } from '../helpers/fakeTools';
import { launch, passOnboarding, stubConfirmDialog, stubOpenDialog } from './launch';

test.skip(process.platform === 'win32', 'CLIs falsas dos E2E ainda não validadas no Windows');

/**
 * Fase 10 (acesso pela rede de casa). Tudo em 127.0.0.1 (DEVFUSION_REMOTE_BIND, só fora do app empacotado):
 * duas instâncias do DevFusion com pastas de dados separadas fazem o papel do Mac e do PC.
 */
const REMOTE_ENV = { DEVFUSION_REMOTE_BIND: '127.0.0.1', DEVFUSION_TEST_PLAIN_SECRETS: '1' };

function freePort(): Promise<number> {
  return new Promise((resolve) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)); }); });
}

/** `window.confirm` do Electron não chega como diálogo ao Playwright: no teste, responde "OK". */
const acceptConfirms = (p: Page) => p.evaluate(() => { window.confirm = () => true; });

const termText = (page: Page, agent: string) => page.locator(`[data-testid="terminal-${agent}"] .xterm-rows`);

let dirs: string[] = [];
let tools: FakeToolDir;
let ws: string;
test.beforeEach(() => {
  dirs = [];
  tools = new FakeToolDir();
  tools.add('claude', SPECS.interactiveAgent('claude'));
  tools.add('codex', SPECS.interactiveAgent('codex'));
  ws = join(realpathSync(mkdtempSync(join(tmpdir(), 'devfusion-ws-'))), 'proj'); mkdirSync(ws);
});
test.afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); tools.cleanup(); rmSync(join(ws, '..'), { recursive: true, force: true }); });
const newDir = () => { const d = mkdtempSync(join(tmpdir(), 'devfusion-e2e-')); dirs.push(d); return d; };

/** Liga o acesso remoto pela tela de Configurações (com o diálogo nativo aceito). */
async function enableRemote(app: ElectronApplication, page: Page, port: number): Promise<void> {
  await page.getByRole('button', { name: 'Configurações' }).click();
  await page.getByTestId('remote-port').fill(String(port));
  await page.getByTestId('remote-port').blur();
  await expect.poll(() => page.evaluate(async () => { const r = await window.devfusion.settings.getAll(); return r.ok ? r.data.remoteAccess.port : 0; })).toBe(port);
  await stubConfirmDialog(app, 1);
  await page.getByTestId('remote-enabled').check();
  await expect(page.getByTestId('remote-server-status')).toContainText(`127.0.0.1:${port}`);
}

test('acesso remoto: desligado por padrão; ligar pede confirmação nativa e recusar não abre porta (R1, R2)', async () => {
  const port = await freePort();
  const { app, page } = await launch(newDir(), { toolDir: tools.dir, extraEnv: REMOTE_ENV });
  try {
    await passOnboarding(page);
    await page.getByRole('button', { name: 'Configurações' }).click();
    await expect(page.getByTestId('remote-enabled')).not.toBeChecked();
    await page.getByTestId('remote-port').fill(String(port));
    await page.getByTestId('remote-port').blur();
    await stubConfirmDialog(app, 0);
    await page.getByTestId('remote-enabled').click();
    await expect(page.getByTestId('remote-enabled')).not.toBeChecked();
    // Ninguém escutando na porta.
    expect(await freePortIsFree(port)).toBe(true);
    await stubConfirmDialog(app, 1);
    await page.getByTestId('remote-enabled').check();
    await expect(page.getByTestId('remote-server-status')).toContainText(`127.0.0.1:${port}`);
    expect(await freePortIsFree(port)).toBe(false);
    await page.getByTestId('remote-enabled').uncheck();
    await expect.poll(() => freePortIsFree(port)).toBe(true);
  } finally { await app.close(); }
});

function freePortIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => { const s = createServer().once('error', () => resolve(false)).listen(port, '127.0.0.1', () => s.close(() => resolve(true))); });
}

test('celular: pareia pelo QR, acompanha, muda o nível de gasto e o limite e usa Parar tudo; terminal fica de fora (R6, R7, R12)', async () => {
  const port = await freePort();
  const { app, page } = await launch(newDir(), { toolDir: tools.dir, extraEnv: REMOTE_ENV });
  try {
    await passOnboarding(page);
    await stubOpenDialog(app, ws);
    await page.getByTestId('workspace-choose').click();
    await page.getByTestId('start-claude').click();
    await expect(termText(page, 'claude')).toContainText('claude falso');

    await enableRemote(app, page, port);
    await page.getByTestId('remote-pair-celular').click();
    await expect(page.getByTestId('remote-qr')).toBeVisible();
    const code = (await page.getByTestId('remote-code').textContent())!.trim();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/);

    // "Celular": janela de navegador num tamanho de celular, sessão separada, aceitando o certificado autoassinado
    // (no aparelho de verdade isso é o aviso do navegador que a pessoa aceita uma vez).
    const phonePromise = app.waitForEvent('window');
    await app.evaluate(({ app: electronApp, BrowserWindow }, url) => {
      electronApp.on('certificate-error', (event, _wc, u, _err, _cert, cb) => { if (u.startsWith('https://127.0.0.1:')) { event.preventDefault(); cb(true); } else cb(false); });
      const w = new BrowserWindow({ width: 390, height: 844, show: true, webPreferences: { partition: 'phone-e2e', sandbox: true, contextIsolation: true } });
      void w.loadURL(url);
    }, `https://127.0.0.1:${port}/pair#c=${code}`);
    const phone = await phonePromise;
    await expect(phone.locator('#pair-code')).toHaveValue(code);
    expect(phone.url()).not.toContain(code); // o código sai da URL
    await phone.locator('#pair-name').fill('iPhone de teste');
    await phone.getByRole('button', { name: 'Parear' }).click();
    await expect(phone.locator('#dash')).toBeVisible();
    await expect(phone.locator('#conn')).toHaveText('ao vivo');
    await expect(phone.locator('#agents')).toContainText('Claude Code');
    await expect(phone.locator('#agents')).toContainText('rodando');

    // A máquina mostra quem está conectado.
    await expect(page.getByTestId('remote-connected-banner')).toContainText('iPhone de teste (celular');
    await expect(page.getByTestId('remote-device')).toContainText('iPhone de teste');

    // Nível de gasto e Eco pelo celular mudam a configuração da máquina.
    await phone.locator('#spend').selectOption('medio');
    await phone.locator('#eco').check();
    await expect.poll(() => page.evaluate(async () => { const r = await window.devfusion.settings.getAll(); return r.ok ? [r.data.orchestrator.spend, r.data.orchestrator.eco] : null; })).toEqual(['medio', true]);
    // Limite semanal.
    await phone.locator('#budget-on').check();
    await phone.locator('#budget-pct').fill('12');
    await phone.locator('#budget-pct').blur();
    await expect.poll(() => page.evaluate(async () => { const r = await window.devfusion.settings.getAll(); return r.ok ? r.data.weeklyBudget : null; })).toEqual({ enabled: true, percent: 12 });

    // O celular não alcança o terminal nem por chamada direta.
    const blocked = await phone.evaluate(async () => (await fetch('/api/call', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-DevFusion': '1' }, body: JSON.stringify({ channel: 'terminal:write', arg: { agent: 'claude', data: 'echo invadiu\r' } }) })).json());
    expect(blocked).toMatchObject({ ok: false, error: { code: 'REMOTE_BLOCKED' } });
    await expect(termText(page, 'claude')).not.toContainText('invadiu');

    // Parar tudo (confirmação na própria página).
    await acceptConfirms(phone);
    await phone.locator('#stop-all').click();
    await expect(page.getByTestId('agent-status-claude')).toHaveText(/sessão encerrada/, { timeout: 15_000 });
    await expect(phone.locator('#agents')).not.toContainText('rodando');

    // Revogar: o celular volta para a tela de pareamento.
    await acceptConfirms(page);
    await page.getByTestId('remote-revoke').click();
    await phone.reload();
    await expect(phone.locator('#pair')).toBeVisible();
  } finally { await app.close(); }
});

test('computador ↔ computador: o PC pareia e controla o Mac pela janela remota; confirmações aparecem no PC (R9, R11, R12)', async () => {
  const port = await freePort();
  const mac = await launch(newDir(), { toolDir: tools.dir, extraEnv: REMOTE_ENV });
  const pcDir = newDir();
  const pc = await launch(pcDir, { toolDir: tools.dir, extraEnv: REMOTE_ENV });
  try {
    await passOnboarding(mac.page);
    await passOnboarding(pc.page);
    await stubOpenDialog(mac.app, ws);
    await mac.page.getByTestId('workspace-choose').click();
    await enableRemote(mac.app, mac.page, port);
    await mac.page.getByTestId('remote-pair-computador').click();
    const code = (await mac.page.getByTestId('remote-code').textContent())!.trim();

    await pc.page.getByRole('button', { name: 'Configurações' }).click();
    await pc.page.getByTestId('remote-connect-address').fill('127.0.0.1');
    await pc.page.getByTestId('remote-connect-port').fill(String(port));
    await pc.page.getByTestId('remote-connect-code').fill(code);
    await pc.page.getByTestId('remote-connect').click();
    await expect(pc.page.getByTestId('remote-connect-msg')).toContainText('Pareado');
    await expect(pc.page.getByTestId('remote-known')).toBeVisible();
    // A chave da outra máquina não fica em texto no arquivo do cliente sem o chaveiro (aqui, modo de teste).
    expect(readFileSync(join(pcDir, 'remote', 'servers.json'), 'utf8')).toContain('plain:');

    const remotePromise = pc.app.waitForEvent('window');
    await pc.page.getByTestId('remote-open').click();
    const remote = await remotePromise;
    await expect(remote.getByTestId('remote-window-banner')).toContainText('Você está controlando');
    await expect(remote.getByTestId('workspace-name')).toHaveText('proj');
    await expect(mac.page.getByTestId('remote-connected-banner')).toContainText('(computador');

    // Inicia o Claude NO MAC a partir do PC e digita no terminal dele.
    await remote.getByTestId('start-claude').click();
    await expect(termText(remote, 'claude')).toContainText('claude falso');
    await expect(termText(mac.page, 'claude')).toContainText('claude falso');
    await remote.locator('[data-testid="terminal-claude"] .xterm').click();
    await remote.keyboard.type('oi do pc');
    await remote.keyboard.press('Enter');
    await expect(termText(remote, 'claude')).toContainText('eco: oi do pc');
    await expect(termText(mac.page, 'claude')).toContainText('eco: oi do pc');

    // Instalar pela rede é recusado.
    const install = await remote.evaluate(async () => window.devfusion.installer.install('git-brew'));
    expect(install).toMatchObject({ ok: false, error: { code: 'REMOTE_BLOCKED' } });

    // Confirmação nativa: aparece no PC (cliente). No Mac o diálogo falharia o teste se fosse chamado.
    await mac.app.evaluate(({ dialog }) => { (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async () => { throw new Error('diálogo apareceu no Mac'); }; });
    await pc.app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { asked: string[] };
      g.asked = [];
      (dialog as unknown as { showMessageBox: unknown }).showMessageBox = async (...args: unknown[]) => { const o = args.find((a) => a && typeof a === 'object' && 'buttons' in (a as object)) as { title: string }; g.asked.push(o.title); return { response: 0, checkboxChecked: false }; };
    });
    const del = await remote.evaluate(async () => window.devfusion.history.deleteAll());
    expect(del).toEqual({ ok: true, data: { ok: true, value: null } }); // recusado no PC → nada apagado
    expect(await pc.app.evaluate(() => (globalThis as unknown as { asked: string[] }).asked)).toEqual([expect.stringContaining('(remoto): Apagar histórico')]);

    // Parar tudo pelo PC encerra o agente no Mac.
    await remote.getByTestId('stop-all').click();
    await expect(mac.page.getByTestId('agent-status-claude')).toHaveText(/sessão encerrada/, { timeout: 15_000 });

    // Revogar no Mac: a janela remota avisa (diálogo no PC) e fecha.
    await stubConfirmDialog(mac.app, 1);
    await acceptConfirms(mac.page);
    await mac.page.getByTestId('remote-revoke').click();
    await expect.poll(() => pc.app.windows().length, { timeout: 15_000 }).toBe(1);
    await expect(mac.page.getByTestId('remote-connected-banner')).toHaveCount(0);
  } finally {
    await pc.app.close();
    await mac.app.close();
  }
});
