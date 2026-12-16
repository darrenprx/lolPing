// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EmoteStage } from '../../src/renderer/overlay/emoteStage';

const STILL = `lolping://emotes/${'a'.repeat(32)}.webp`;
const ORIGINAL = `lolping://emotes/${'f'.repeat(64)}.anim`;
const custom = (url: string, fx = 0) => ({ kind: 'custom' as const, url, animated: false, fx });

let layer: HTMLElement;
let stage: EmoteStage;
const imgOf = (): HTMLImageElement | null => layer.querySelector('.emote img');

beforeEach(() => {
  vi.useFakeTimers();
  layer = document.createElement('div');
  stage = new EmoteStage(layer);
});
afterEach(() => vi.useRealTimers());

describe('EmoteStage', () => {
  it('swaps the image of a live emote showing the still and leaves others alone', () => {
    stage.spawn('peer-1', custom(STILL, 3), 10, 20, { sizePx: 150, tag: { name: 'Bob', color: 2 } });
    stage.spawn('peer-2', custom(STILL), 30, 40, { sizePx: 150 });
    const [first, second] = Array.from(layer.querySelectorAll<HTMLElement>('.emote'));
    stage.swap('peer-1', STILL, ORIGINAL);
    expect(first.querySelector('img')?.getAttribute('src')).toBe(ORIGINAL);
    expect(second.querySelector('img')?.getAttribute('src')).toBe(STILL);
    // position, effect and tag stay
    expect(first.style.left).toBe('10px');
    expect(first.querySelector('.fx')?.className).toBe('fx v3');
    expect(first.querySelector('.tag')?.textContent).toBe('Bob');
    expect(layer.querySelectorAll('.emote')).toHaveLength(2);
  });

  it('does nothing when the emote shows something else, belongs to nobody, or is not a custom image', () => {
    stage.spawn('peer-1', custom(`lolping://emotes/${'b'.repeat(32)}.webp`), 1, 1, { sizePx: 150 });
    stage.spawn('peer-2', { kind: 'bundled', slug: 'facepalm' }, 1, 1, { sizePx: 150 });
    stage.swap('peer-1', STILL, ORIGINAL);
    stage.swap('peer-2', STILL, ORIGINAL);
    stage.swap('nobody', STILL, ORIGINAL);
    expect(imgOf()?.getAttribute('src')).toBe(`lolping://emotes/${'b'.repeat(32)}.webp`);
    expect(layer.querySelectorAll('img')).toHaveLength(2);
    expect(Array.from(layer.querySelectorAll('img')).some((i) => i.getAttribute('src') === ORIGINAL)).toBe(false);
  });

  it('swaps only once, and keeps the emote on its original timer', () => {
    stage.spawn('peer-1', custom(STILL), 1, 1, { sizePx: 150 });
    stage.swap('peer-1', STILL, ORIGINAL);
    stage.swap('peer-1', STILL, `lolping://emotes/${'e'.repeat(64)}.anim`); // the emote no longer shows the still
    expect(imgOf()?.getAttribute('src')).toBe(ORIGINAL);
    vi.advanceTimersByTime(60_000);
    expect(layer.querySelectorAll('.emote')).toHaveLength(0);
  });

  it('goes back to the still when a swapped-in original fails to load, and shows ? only if the still fails too', () => {
    stage.spawn('peer-1', custom(STILL), 1, 1, { sizePx: 150 });
    stage.swap('peer-1', STILL, ORIGINAL);
    const img = imgOf();
    img?.dispatchEvent(new Event('error'));
    expect(imgOf()?.getAttribute('src')).toBe(STILL);
    imgOf()?.dispatchEvent(new Event('error'));
    expect(layer.querySelector('.bubble')).not.toBeNull();
    expect(layer.querySelector('img')).toBeNull();
  });

  it('shows the still when a spawned original fails to load', () => {
    stage.spawn('peer-1', { ...custom(ORIGINAL), animated: true, still: STILL }, 1, 1, { sizePx: 150 });
    expect(imgOf()?.getAttribute('src')).toBe(ORIGINAL);
    imgOf()?.dispatchEvent(new Event('error'));
    expect(imgOf()?.getAttribute('src')).toBe(STILL);
  });
});
