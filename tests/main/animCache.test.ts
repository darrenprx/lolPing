import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANIM_CACHE_MAX_BYTES, ANIM_CACHE_MAX_FILES, AnimCache } from '../../src/main/animCache';

const HASH = (n: number): string => n.toString(16).padStart(64, '0');
const bytesOf = (size: number): Uint8Array => new Uint8Array(size).fill(7);
const files = (dir: string): string[] => readdirSync(dir).filter((f) => /\.(gif|webp)$/.test(f));
const NONE: ReadonlySet<string> = new Set();

let dir: string;
let clock: number;
let evicted: string[];
let cache: AnimCache;

beforeEach(() => {
  dir = join(mkdtempSync(join(tmpdir(), 'lolping-anim-cache-')), 'emote-anim-cache');
  clock = Date.now() + 5000;
  evicted = [];
  cache = new AnimCache(dir, () => clock, (a) => evicted.push(a), { maxBytes: 1000, maxFiles: 3 });
});

afterEach(() => {
  rmSync(join(dir, '..'), { recursive: true, force: true });
});

describe('AnimCache', () => {
  it('uses the spec caps by default', () => {
    expect(ANIM_CACHE_MAX_BYTES).toBe(100 * 1024 * 1024);
    expect(ANIM_CACHE_MAX_FILES).toBe(200);
  });

  it('stores an original under its hash and extension and finds it again', async () => {
    expect(await cache.put(HASH(1), 'gif', bytesOf(100), NONE)).toBe(true);
    expect(await cache.put(HASH(2), 'webp', bytesOf(100), NONE)).toBe(true);
    expect(cache.fileOf(HASH(1))).toBe(join(dir, `${HASH(1)}.gif`));
    expect(cache.fileOf(HASH(2))).toBe(join(dir, `${HASH(2)}.webp`));
    expect(cache.fileOf(HASH(3))).toBeNull();
  });

  it('refuses a name that is not 64 hex characters', async () => {
    expect(await cache.put('../escape', 'gif', bytesOf(10), NONE)).toBe(false);
    expect(existsSync(dir)).toBe(false);
  });

  it('evicts least recently used first and calls onEvict for each', async () => {
    for (let n = 1; n <= 3; n++) {
      clock += 10;
      await cache.put(HASH(n), 'gif', bytesOf(100), NONE);
    }
    clock += 10;
    await cache.put(HASH(4), 'gif', bytesOf(100), NONE); // one over the file cap
    expect(evicted).toEqual([HASH(1)]);
    expect(cache.fileOf(HASH(1))).toBeNull();
    expect(files(dir)).toHaveLength(3);

    clock += 10;
    await cache.put(HASH(5), 'gif', bytesOf(950), NONE); // 1000-byte cap: only this one fits
    expect(evicted).toEqual([HASH(1), HASH(2), HASH(3), HASH(4)]);
    expect(files(dir)).toEqual([`${HASH(5)}.gif`]);
  });

  it('never evicts an original in keep, and roomFor says no once keep fills the budget', async () => {
    await cache.put(HASH(1), 'gif', bytesOf(400), NONE);
    clock += 10;
    await cache.put(HASH(2), 'gif', bytesOf(400), NONE);
    const keep = new Set([HASH(1), HASH(2)]);
    expect(cache.roomFor(200, keep)).toBe(true);
    expect(cache.roomFor(201, keep)).toBe(false);

    clock += 10;
    await cache.put(HASH(3), 'gif', bytesOf(100), keep);
    clock += 10;
    await cache.put(HASH(4), 'gif', bytesOf(100), keep); // over the byte cap: only the unkept one can go
    expect(cache.fileOf(HASH(1))).not.toBeNull();
    expect(cache.fileOf(HASH(2))).not.toBeNull();
    expect(evicted).toEqual([HASH(3)]);
    expect(cache.fileOf(HASH(4))).not.toBeNull();
  });

  it('roomFor counts the file cap too', async () => {
    for (let n = 1; n <= 3; n++) await cache.put(HASH(n), 'gif', bytesOf(10), NONE);
    expect(cache.roomFor(10, new Set([HASH(1), HASH(2)]))).toBe(true);
    expect(cache.roomFor(10, new Set([HASH(1), HASH(2), HASH(3)]))).toBe(false);
  });

  it('counts touch as a use', async () => {
    for (let n = 1; n <= 3; n++) {
      clock += 10;
      await cache.put(HASH(n), 'gif', bytesOf(100), NONE);
    }
    clock += 10;
    cache.touch(HASH(1)); // shown on screen just now
    clock += 10;
    await cache.put(HASH(4), 'webp', bytesOf(100), NONE);
    expect(evicted).toEqual([HASH(2)]);
    expect(cache.fileOf(HASH(1))).not.toBeNull();
  });

  it('replaces the old file when the same original arrives in the other format', async () => {
    await cache.put(HASH(1), 'gif', bytesOf(100), NONE);
    await cache.put(HASH(1), 'webp', bytesOf(100), NONE);
    expect(files(dir)).toEqual([`${HASH(1)}.webp`]);
    expect(cache.fileOf(HASH(1))).toBe(join(dir, `${HASH(1)}.webp`));
  });

  it('rebuilds the index at launch and removes stale temp files only', async () => {
    await cache.put(HASH(1), 'gif', bytesOf(100), NONE);
    await cache.put(HASH(2), 'webp', bytesOf(100), NONE);
    const old = join(dir, `${HASH(3)}.gif.tmp`);
    const fresh = join(dir, `${HASH(4)}.gif.tmp`);
    writeFileSync(old, 'left by a crash');
    writeFileSync(fresh, 'owned by a live put');
    writeFileSync(join(dir, 'note.txt'), 'not ours');
    const ago = new Date(Date.now() - 10 * 60_000);
    utimesSync(old, ago, ago);

    const relaunched = new AnimCache(dir, () => clock, (a) => evicted.push(a), { maxBytes: 1000, maxFiles: 3 });
    await relaunched.present();
    expect(relaunched.fileOf(HASH(1))).toBe(join(dir, `${HASH(1)}.gif`));
    expect(relaunched.fileOf(HASH(2))).toBe(join(dir, `${HASH(2)}.webp`));
    expect(existsSync(old)).toBe(false);
    expect(existsSync(fresh)).toBe(true);
    expect(existsSync(join(dir, 'note.txt'))).toBe(true);
  });

  it('applies the caps at launch', async () => {
    for (let n = 1; n <= 3; n++) await cache.put(HASH(n), 'gif', bytesOf(100), NONE);
    const smaller = new AnimCache(dir, () => clock, (a) => evicted.push(a), { maxBytes: 1000, maxFiles: 2 });
    await smaller.present();
    expect(files(dir)).toHaveLength(2);
    expect(evicted).toHaveLength(1);
  });

  it('returns false and logs once when the folder cannot be written', async () => {
    mkdirSync(dir, { recursive: true });
    const blocker = join(dir, 'blocked');
    writeFileSync(blocker, 'a file where the cache folder should be');
    const broken = new AnimCache(blocker, () => clock, () => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await broken.put(HASH(1), 'gif', bytesOf(100), NONE)).toBe(false);
    expect(await broken.put(HASH(2), 'webp', bytesOf(100), NONE)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(broken.fileOf(HASH(1))).toBeNull();
    warn.mockRestore();
  });
});
