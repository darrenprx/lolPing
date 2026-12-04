import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { describe, expect, it } from 'vitest';
import { HELPER_VERSION, parseHelperLine, type HelperEvent } from '../../src/shared/protocol';

const exe = resolve(__dirname, '../../native/hook-helper/build', process.platform === 'win32' ? 'hook-helper.exe' : 'hook-helper');
const ALT = 164, CTRL = 162, WIN = 91, KEY_P = 80, KEY_T = 84;
const config = {
  type: 'config', trigger: 'alt', triggerVk: 0, clickPing: false, emoteTrigger: 'ctrl', emoteTriggerVk: 0, emoteClick: false,
  dragThresholdPx: 8, toggleMods: 3, toggleVk: 80, textMods: 3, textVk: 84, enabled: true,
};

async function simulate(lines: object[]): Promise<HelperEvent[]> {
  expect(existsSync(exe), 'run `npm run build:helper` first').toBe(true);
  const child = spawn(exe, ['--simulate'], { stdio: ['pipe', 'pipe', 'inherit'] });
  const events: HelperEvent[] = [];
  const rl = createInterface({ input: child.stdout });
  rl.on('line', (l) => {
    const e = parseHelperLine(l);
    if (e) events.push(e);
  });
  for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
  child.stdin.end();
  await once(rl, 'close');
  return events;
}

const sim = (ev: string, extra: Record<string, unknown> = {}) => ({ type: 'sim', ev, ...extra });

describe('hook-helper --simulate', () => {
  it('announces itself first', async () => {
    const events = await simulate([]);
    expect(events[0]).toEqual({ type: 'ready', version: HELPER_VERSION });
    expect(HELPER_VERSION).toBe(8);
  });

  it('opens and releases the wheel on Alt+drag', async () => {
    const events = await simulate([
      config,
      sim('kdown', { vk: ALT }),
      sim('mdown', { btn: 'left', x: 100, y: 100 }),
      sim('move', { x: 130, y: 100 }),
      sim('mup', { btn: 'left', x: 140, y: 90 }),
    ]);
    const protocol = events.filter((e) => e.type !== 'sim' && e.type !== 'ready');
    expect(protocol).toEqual([
      { type: 'wheelOpen', x: 100, y: 100, wheel: 'ping' },
      { type: 'wheelMove', x: 130, y: 100, wheel: 'ping' },
      { type: 'wheelRelease', x: 140, y: 90, wheel: 'ping' },
    ]);
    const simLines = events.filter((e) => e.type === 'sim');
    expect(simLines.map((e) => (e.type === 'sim' ? e.swallow : null))).toEqual([false, true, false, true]);
  });

  it('opens and releases the emote wheel on Ctrl+drag', async () => {
    const events = await simulate([
      config,
      sim('kdown', { vk: CTRL }),
      sim('mdown', { btn: 'left', x: 100, y: 100 }),
      sim('move', { x: 130, y: 100 }),
      sim('mup', { btn: 'left', x: 140, y: 90 }),
    ]);
    const protocol = events.filter((e) => e.type !== 'sim' && e.type !== 'ready');
    expect(protocol).toEqual([
      { type: 'wheelOpen', x: 100, y: 100, wheel: 'emote' },
      { type: 'wheelMove', x: 130, y: 100, wheel: 'emote' },
      { type: 'wheelRelease', x: 140, y: 90, wheel: 'emote' },
    ]);
    const simLines = events.filter((e) => e.type === 'sim');
    expect(simLines.map((e) => (e.type === 'sim' ? e.swallow : null))).toEqual([false, true, false, true]);
  });

  it('leaves Ctrl+drag alone when the emote key is off', async () => {
    const events = await simulate([
      { ...config, emoteTrigger: 'off' },
      sim('kdown', { vk: CTRL }),
      sim('mdown', { btn: 'left', x: 100, y: 100 }),
      sim('move', { x: 130, y: 100 }),
      sim('mup', { btn: 'left', x: 140, y: 90 }),
    ]);
    expect(events.filter((e) => e.type !== 'sim' && e.type !== 'ready')).toEqual([]);
    expect(events.filter((e) => e.type === 'sim').every((e) => e.type === 'sim' && !e.swallow)).toBe(true);
  });

  it('parses ask wheel events and triggerUp', async () => {
    const events = await simulate([
      { ...config, askTrigger: 'win', askTriggerVk: 0, askClick: true },
      sim('kdown', { vk: WIN }),
      sim('mdown', { btn: 'left', x: 100, y: 100 }),
      sim('move', { x: 130, y: 100 }),
      sim('mup', { btn: 'left', x: 140, y: 90 }),
      sim('mdown', { btn: 'left', x: 50, y: 60 }),
      sim('mup', { btn: 'left', x: 50, y: 60 }),
      sim('kup', { vk: WIN }),
    ]);
    expect(events.filter((e) => e.type !== 'sim' && e.type !== 'ready')).toEqual([
      { type: 'wheelOpen', x: 100, y: 100, wheel: 'ask' },
      { type: 'wheelMove', x: 130, y: 100, wheel: 'ask' },
      { type: 'wheelRelease', x: 140, y: 90, wheel: 'ask' },
      { type: 'click', x: 50, y: 60, wheel: 'ask' },
      { type: 'triggerUp', wheel: 'ask' },
    ]);
    // The Win-up carried an ask, so it is masked: Start stays closed.
    expect(events.at(-1)).toEqual({ type: 'sim', swallow: true, inject: 'kdown:252,kup:252,kup:91' });
  });

  it('opens the words box on a double tap and reports scrolls while watching', async () => {
    const events = await simulate([
      { ...config, askTrigger: 'win', askTriggerVk: 0, askDoubleTap: true },
      sim('move', { x: 40, y: 50, t: 0 }),
      sim('kdown', { vk: WIN, t: 10 }),
      sim('kup', { vk: WIN, t: 100 }),
      sim('kdown', { vk: WIN, t: 200 }),
      sim('kup', { vk: WIN, t: 300 }),
      // No watch yet: a scroll is not reported.
      sim('scroll', { x: 41, y: 51, t: 1000 }),
      { type: 'staleWatch', on: true },
      sim('scroll', { x: 42, y: 52, t: 1100 }),
      // Within 100 ms of the last report: coalesced.
      sim('scroll', { x: 43, y: 53, t: 1150 }),
      sim('scroll', { x: 44, y: 54, t: 1300 }),
      { type: 'staleWatch', on: false },
      sim('scroll', { x: 45, y: 55, t: 2000 }),
    ]);
    expect(events.filter((e) => e.type !== 'sim' && e.type !== 'ready')).toEqual([
      { type: 'askWords', x: 40, y: 50 },
      { type: 'scroll', x: 42, y: 52 },
      { type: 'scroll', x: 44, y: 54 },
    ]);
    // A scroll is never swallowed.
    const scrolls = events.filter((e) => e.type === 'sim').slice(-5);
    expect(scrolls.every((e) => e.type === 'sim' && !e.swallow)).toBe(true);
  });

  it('replays a plain Alt+click', async () => {
    const events = await simulate([
      config,
      sim('kdown', { vk: ALT }),
      sim('mdown', { btn: 'left', x: 5, y: 5 }),
      sim('mup', { btn: 'left', x: 5, y: 5 }),
    ]);
    expect(events.at(-1)).toEqual({ type: 'sim', swallow: true, inject: 'down:left,up:left' });
  });

  it('reports the toggle hotkey', async () => {
    const events = await simulate([
      config, sim('kdown', { vk: CTRL }), sim('kdown', { vk: ALT }), sim('kdown', { vk: KEY_P }),
    ]);
    expect(events).toContainEqual({ type: 'toggled', enabled: false });
  });

  it('reports the text shortcut and swallows its key', async () => {
    const events = await simulate([
      config, sim('kdown', { vk: CTRL }), sim('kdown', { vk: ALT }), sim('kdown', { vk: KEY_T }), sim('kup', { vk: KEY_T }),
    ]);
    expect(events).toContainEqual({ type: 'textRequested' });
    const keyLines = events.filter((e) => e.type === 'sim').slice(-2);
    expect(keyLines.every((e) => e.type === 'sim' && e.swallow)).toBe(true);
  });

  it('shows the panel on Tab down, hides it on Tab up, and swallows both', async () => {
    const events = await simulate([
      { ...config, panelVk: 9 }, sim('kdown', { vk: 9 }), sim('kup', { vk: 9 }),
    ]);
    const protocol = events.filter((e) => e.type !== 'ready');
    expect(protocol).toEqual([
      { type: 'panel', show: true }, { type: 'sim', swallow: true, inject: '' },
      { type: 'panel', show: false }, { type: 'sim', swallow: true, inject: '' },
    ]);
  });

  it('leaves Tab alone while the panel key is off', async () => {
    const events = await simulate([{ ...config, panelVk: 0 }, sim('kdown', { vk: 9 })]);
    expect(events.filter((e) => e.type !== 'ready')).toEqual([{ type: 'sim', swallow: false, inject: '' }]);
  });

  it('answers the program questions with no programs', async () => {
    const events = await simulate([{ type: 'getForegroundApp' }, { type: 'getAppList' }]);
    expect(events.filter((e) => e.type !== 'ready')).toEqual([
      { type: 'foregroundApp', name: '' }, { type: 'appList', apps: [] },
    ]);
  });

  it('takes a window to bring to the front without an error', async () => {
    const events = await simulate([{ type: 'focusWindow', hwnd: 4196478 }]);
    expect(events.filter((e) => e.type !== 'ready')).toEqual([]);
  });

  it('reports invalid commands as errors', async () => {
    const events = await simulate([{ type: 'bogus' }]);
    expect(events.some((e) => e.type === 'error')).toBe(true);
  });
});
