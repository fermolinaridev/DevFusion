import { expect, test } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FakeToolDir } from '../helpers/fakeTools';
import { launch, passOnboarding } from './launch';

// Usa a área de transferência real; o conteúdo anterior é copiado antes e devolvido no fim.
test('colar texto no terminal com o teclado', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devfusion-e2e-'));
  const tools = new FakeToolDir();
  const { app, page } = await launch(dir, { toolDir: tools.dir });
  try {
    await passOnboarding(page);
    await app.evaluate(async ({ clipboard, ClipboardItem, ipcMain }) => {
      const g = globalThis as unknown as { saved: Electron.ClipboardItem[]; writes: string[] };
      // Lê os dados já: depois da primeira escrita o conteúdo original não existe mais.
      const saved: Electron.ClipboardItem[] = [];
      for (const item of await clipboard.read()) {
        const data: Record<string, Blob> = {};
        for (const type of item.types) data[type] = await item.getType(type) as Blob;
        if (item.types.length) saved.push(new ClipboardItem(data));
      }
      g.saved = saved;
      g.writes = [];
      ipcMain.removeHandler('terminal:write');
      ipcMain.handle('terminal:write', (_e, arg: { data: string }) => { g.writes.push(arg.data); return { ok: true, data: undefined }; });
    });
    const paste = async (text: string, combo: string) => {
      await app.evaluate(async ({ clipboard }, t) => { (globalThis as unknown as { writes: string[] }).writes = []; await clipboard.writeText(t); }, text);
      await page.locator('[data-testid="terminal-claude"] .xterm-helper-textarea').focus({ timeout: 5_000 });
      await page.keyboard.press(combo);
    };
    const written = () => app.evaluate(() => (globalThis as unknown as { writes: string[] }).writes.join(''));

    const combos = process.platform === 'darwin' ? ['Meta+V'] : ['Control+V', 'Control+Shift+V', 'Shift+Insert'];
    for (const combo of combos) {
      await paste('primeira linha\nação 😀', combo);
      await expect.poll(written).toBe('primeira linha\ração 😀');
      await page.waitForTimeout(300); // nada de colagem dupla
      expect(await written()).toBe('primeira linha\ração 😀');
    }
    const big = 'texto longo '.repeat(12_000);
    await paste(big, combos[0]!);
    await expect.poll(async () => (await written()) === big).toBe(true);
  } finally {
    await app.evaluate(async ({ clipboard }) => {
      const { saved } = globalThis as unknown as { saved?: Electron.ClipboardItem[] };
      if (saved?.length) await clipboard.write(saved); else if (saved) clipboard.clear();
    });
    await app.close();
    rmSync(dir, { recursive: true, force: true });
    tools.cleanup();
  }
});
