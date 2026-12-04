import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  levels: [] as string[],
  isMac: false,
}));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  class FakeWindow extends EventEmitter {
    private destroyed = false;
    webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });

    setAlwaysOnTop(_flag: boolean, level: string): void {
      h.levels.push(level);
    }

    shown = false;

    isDestroyed(): boolean {
      return this.destroyed;
    }

    show(): void {
      this.shown = true;
    }

    focus(): void {}

    close(): void {
      this.destroyed = true;
      this.emit('closed');
    }

    destroy(): void {
      this.close();
    }
  }

  return {
    BrowserWindow: FakeWindow,
    ipcMain: { handle: vi.fn(), on: vi.fn() },
    screen: { getDisplayNearestPoint: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  };
});

vi.mock('../../src/main/paths', () => ({
  get IS_MAC() {
    return h.isMac;
  },
  loadPage: () => Promise.resolve(),
  pageUrl: () => 'lolping://app/text/index.html',
  preloadPath: () => 'preload.js',
}));

beforeEach(() => {
  vi.useFakeTimers();
  h.levels.length = 0;
  h.isMac = false;
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
});

async function openTextBox(): Promise<void> {
  const { openTextWindow, closeTextWindow } = await import('../../src/main/textWindow');
  openTextWindow({ x: 100, y: 100 }, { placeholder: '', hint: '', unknown: '', votesOff: '' });
  expect(h.levels).toEqual([h.isMac ? 'floating' : 'screen-saver']);
  closeTextWindow();
}

describe('text window focus', () => {
  it('brings the box to the front once it is shown, and again when asked to open while open', async () => {
    const { closeTextWindow, openTextWindow, registerTextWindow, textWindow } = await import('../../src/main/textWindow');
    const raised: Array<{ shown: boolean }> = [];
    registerTextWindow(() => 'sent', (w) => raised.push(w as unknown as { shown: boolean }));
    const strings = { placeholder: '', hint: '', unknown: '', votesOff: '' };
    openTextWindow({ x: 100, y: 100 }, strings);
    const w = textWindow() as unknown as { shown: boolean; emit: (e: string) => boolean };
    expect(raised).toEqual([]);
    w.emit('ready-to-show');
    expect(raised).toEqual([w]);
    expect(w.shown).toBe(true);
    openTextWindow({ x: 100, y: 100 }, strings);
    expect(raised).toEqual([w, w]);
    closeTextWindow();
  });
});

describe('text window always-on-top level', () => {
  it('leaves the macOS IME candidate window above the text box', async () => {
    h.isMac = true;
    await openTextBox();
  });

  it('keeps the existing top level on other platforms', async () => {
    await openTextBox();
  });
});
