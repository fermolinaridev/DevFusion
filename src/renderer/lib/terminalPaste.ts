/** Limite por mensagem do IPC `terminal:write` é 65.536 caracteres; colagens maiores vão em partes. */
export const TERMINAL_WRITE_CHUNK = 32_768;

/** Divide o texto sem partir pares substitutos (emoji) no meio. */
export function chunkTerminalInput(data: string, size = TERMINAL_WRITE_CHUNK): string[] {
  const parts: string[] = [];
  let i = 0;
  while (i < data.length) {
    let end = Math.min(i + size, data.length);
    const last = data.charCodeAt(end - 1);
    if (end < data.length && end - i > 1 && last >= 0xd800 && last <= 0xdbff) end -= 1;
    parts.push(data.slice(i, end));
    i = end;
  }
  return parts;
}

interface KeyLike { code: string; key: string; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }

/**
 * Ctrl+V, Ctrl+Shift+V e Shift+Insert no Windows/Linux. O xterm converteria Ctrl+V em ^V e
 * cancelaria a colagem do sistema. No macOS a colagem é ⌘V, e Ctrl+V continua sendo da CLI.
 */
export function isPasteShortcut(e: KeyLike, isMac: boolean): boolean {
  if (isMac || e.altKey || e.metaKey) return false;
  if (e.ctrlKey) return e.key.toLowerCase() === 'v';
  return e.shiftKey && e.code === 'Insert';
}
