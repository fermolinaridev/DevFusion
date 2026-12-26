import { describe, expect, it } from 'vitest';
import { chunkTerminalInput, isPasteShortcut } from '../../src/renderer/lib/terminalPaste';

const base = { code: 'KeyV', key: 'v', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
const key = (o: Partial<typeof base>) => ({ ...base, ...o });

describe('colagem no terminal', () => {
  it('reconhece os atalhos de colar do Windows/Linux e deixa o Ctrl+V do macOS para a CLI', () => {
    expect(isPasteShortcut(key({ ctrlKey: true }), false)).toBe(true);
    expect(isPasteShortcut(key({ ctrlKey: true, shiftKey: true, key: 'V' }), false)).toBe(true);
    expect(isPasteShortcut(key({ shiftKey: true, code: 'Insert', key: 'Insert' }), false)).toBe(true);
    expect(isPasteShortcut(key({}), false)).toBe(false);
    expect(isPasteShortcut(key({ altKey: true }), false)).toBe(false); // Alt+V: imagem no Claude Code
    expect(isPasteShortcut(key({ ctrlKey: true, code: 'KeyC', key: 'c' }), false)).toBe(false);
    expect(isPasteShortcut(key({ ctrlKey: true }), true)).toBe(false);
  });

  it('divide colagens grandes sem perder texto nem partir emoji', () => {
    const text = 'a' + '😀'.repeat(50_000);
    const parts = chunkTerminalInput(text);
    expect(parts.join('')).toBe(text);
    expect(parts.every((p) => p.length <= 65_536 && !/[\ud800-\udbff]$/.test(p))).toBe(true);
    expect(chunkTerminalInput('x')).toEqual(['x']);
  });
});
