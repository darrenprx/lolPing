import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AnimCache } from '../../src/main/animCache';
import type { FetchOptions, FetchResult } from '../../src/main/animClient';
import { ANIM_REFUSED_MS, ANIM_RETRY_MS, ANIM_UNREACHABLE_MS } from '../../src/main/animScheduler';
import { ANIM_DISK_BACKOFF_MS, ANIM_TICK_MS, AnimSync } from '../../src/main/animSync';
import type { AnimPeer } from '../../src/main/roomManager';
import { ANIM_MAX_BYTES, customAnimUrl, originalAnimUrl } from '../../src/shared/emotes';

const SELF = 'ffffffffffffffff';
const P1 = '1111111111111111';
const P2 = '2222222222222222';
const P3 = '3333333333333333';
const H = (n: number): string => n.toString(16).padStart(32, '0');
const A = (n: number): string => `a${n}`.padStart(64, '0');
const PORT = 47999;
const KEY = Buffer.alloc(32, 5);
const pk = generateKeyPairSync('ed25519').publicKey;
const peer = (id: string, em: string[], ip = '192.168.1.20'): AnimPeer => ({ peer: id, em, ip, pk });
const bytesOf = (size: number): Uint8Array => new Uint8Array(size).fill(7);
const got = (a: string, size = 200): FetchResult => ({ kind: 'got', a, fmt: 'gif', bytes: bytesOf(size) });
/** Lets every pending promise continuation run; not a timed wait. */
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

interface Call {
  o: FetchOptions;
  resolve(r: FetchResult): void;
}

let root: string;
let dir: string;
let clock: number;
let peers: AnimPeer[];
let active: boolean;
let key: Buffer | null;
let own: Map<string, { a: string; url: string }>;
let calls: Call[];
/** Off: the fake keeps running after an abort, so a test can land a result late. */
let honourAbort: boolean;
let ready: Array<[string, string, string]>;
let cache: AnimCache;
let sync: AnimSync;

function fakeFetch(o: FetchOptions): Promise<FetchResult> {
  return new Promise((resolve) => {
    let settled = false;
    const call: Call = {
      o,
      resolve: (r) => {
        if (settled) return;
        settled = true;
        resolve(r);
      },
    };
    // The real client turns an abort into 'failed' at once.
    if (honourAbort) o.signal.addEventListener('abort', () => call.resolve({ kind: 'failed' }), { once: true });
    calls.push(call);
  });
}

function make(limits?: { maxBytes: number; maxFiles: number }): void {
  cache = new AnimCache(dir, () => clock, (a) => sync.evicted(a), limits);
  sync = new AnimSync({
    now: () => clock,
    active: () => active,
    peers: () => peers,
    selfId: () => SELF,
    key: () => key,
    randomBytes: (n) => new Uint8Array(n).fill(9),
    own: (hash) => own.get(hash) ?? null,
    fetch: fakeFetch,
    cache,
    port: PORT,
  });
  sync.on('ready', (p: string, h: string, url: string) => ready.push([p, h, url]));
}

/** Every file in the cache folder, temp files included. */
const filesIn = (): string[] => (existsSync(dir) ? readdirSync(dir) : []);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'lolping-anim-sync-'));
  dir = join(root, 'emote-anim-cache');
  clock = 1_000_000;
  peers = [];
  active = true;
  key = KEY;
  own = new Map();
  calls = [];
  honourAbort = true;
  ready = [];
  make();
});

afterEach(async () => {
  sync.stop();
  await cache.present(); // queues behind any put still writing, so the folder can go
  rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('AnimSync', () => {
  it('ticks every two seconds', () => {
    expect(ANIM_TICK_MS).toBe(2000);
  });

  it('fetches announced originals from LAN peers and emits ready with the cached URL', async () => {
    peers = [peer(P1, [H(1)], '10.0.0.7')];
    sync.tick();
    expect(calls).toHaveLength(1);
    const o = calls[0].o;
    expect(o.host).toBe('10.0.0.7');
    expect(o.port).toBe(PORT);
    expect(o.key).toBe(KEY);
    expect(o.owner).toBe(pk);
    expect(o.req).toEqual({ v: 1, to: P1, from: SELF, h: H(1), n: Buffer.alloc(16, 9).toString('base64') });
    expect(o.have(A(1))).toBe(false);

    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toEqual([[P1, H(1), originalAnimUrl(A(1))]]));
    expect(cache.fileOf(A(1))).toBe(join(dir, `${A(1)}.gif`));
    expect(sync.originalUrl(P1, H(1))).toBe(originalAnimUrl(A(1)));
    expect(sync.originalUrl(P1, H(2))).toBeNull();

    sync.tick();
    expect(calls).toHaveLength(1); // bound: not fetched again
  });

  it('binds to our own file when the header matches our original', async () => {
    own.set(H(1), { a: A(1), url: customAnimUrl(H(1)) });
    peers = [peer(P1, [H(1)])];
    sync.tick();
    expect(calls[0].o.have(A(1))).toBe(true);
    expect(calls[0].o.have(A(2))).toBe(false);

    calls[0].resolve({ kind: 'have', a: A(1) });
    await vi.waitFor(() => expect(ready).toEqual([[P1, H(1), customAnimUrl(H(1))]]));
    expect(sync.originalUrl(P1, H(1))).toBe(customAnimUrl(H(1)));
    expect(filesIn()).toEqual([]); // our own file is not copied into the cache
  });

  it('looks up originals by sender, so two members with one still each show their own', async () => {
    peers = [peer(P1, [H(1)]), peer(P2, [H(1)], '192.168.1.21')];
    sync.tick();
    expect(calls.map((c) => c.o.req.to)).toEqual([P1, P2]);
    calls[0].resolve(got(A(1)));
    calls[1].resolve(got(A(2)));
    await vi.waitFor(() => expect(ready).toHaveLength(2));
    expect(sync.originalUrl(P1, H(1))).toBe(originalAnimUrl(A(1)));
    expect(sync.originalUrl(P2, H(1))).toBe(originalAnimUrl(A(2)));
  });

  it('stops prefetching when bound originals fill the cache, and a placement evicts the least used', async () => {
    sync.stop();
    make({ maxBytes: ANIM_MAX_BYTES * 10, maxFiles: 2 });
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)]), peer(P3, [H(3)])];
    sync.tick();
    expect(calls.map((c) => c.o.req.to)).toEqual([P1, P2]);
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    clock += 10;
    calls[1].resolve(got(A(2)));
    await vi.waitFor(() => expect(ready).toHaveLength(2));

    sync.tick();
    expect(calls).toHaveLength(2); // two bound originals fill the 2-file cap: no prefetch for P3

    clock += 10;
    sync.placed(P3, H(3));
    expect(calls).toHaveLength(3); // the placement starts it without waiting for the next tick
    expect(calls[2].o.req).toMatchObject({ to: P3, h: H(3) });
    calls[2].resolve(got(A(3)));
    await vi.waitFor(() => expect(ready).toHaveLength(3));
    expect(sync.originalUrl(P3, H(3))).toBe(originalAnimUrl(A(3)));
    expect(cache.fileOf(A(1))).toBeNull(); // least recently used, so it made room
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    expect(sync.originalUrl(P2, H(2))).toBe(originalAnimUrl(A(2)));

    sync.tick();
    expect(calls).toHaveLength(3); // still full: P1's comes back only when they place it
  });

  it('never refetches an original a placement evicted until it is placed again', async () => {
    sync.stop();
    make({ maxBytes: ANIM_MAX_BYTES * 10, maxFiles: 2 });
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)]), peer(P3, [H(3)])];
    sync.placed(P1, H(1));
    sync.placed(P2, H(2));
    expect(calls.map((c) => c.o.req.to)).toEqual([P1, P2]);
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    clock += 10;
    calls[1].resolve(got(A(2)));
    await vi.waitFor(() => expect(ready).toHaveLength(2));

    clock += 10;
    sync.placed(P3, H(3));
    calls[2].resolve(got(A(3))); // evicts A(1), whose placement was already spent
    await vi.waitFor(() => expect(ready).toHaveLength(3));
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    for (let i = 0; i < 5; i++) {
      clock += ANIM_TICK_MS;
      sync.tick();
    }
    expect(calls).toHaveLength(3);
  });

  it('does not cascade evictions when members re-ping originals they already have bound', async () => {
    sync.stop();
    make({ maxBytes: ANIM_MAX_BYTES * 10, maxFiles: 3 });
    const P4 = '4444444444444444';
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)]), peer(P3, [H(3)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    clock += 10;
    calls[1].resolve(got(A(2)));
    await vi.waitFor(() => expect(ready).toHaveLength(2));
    clock += 10;
    sync.tick();
    calls[2].resolve(got(A(3)));
    await vi.waitFor(() => expect(ready).toHaveLength(3));
    peers = [...peers, peer(P4, [H(4)])];
    sync.tick();
    expect(calls).toHaveLength(3); // the 3-file cap is full: no prefetch for P4

    for (const [p, n] of [[P1, 1], [P2, 2], [P3, 3]] as const) sync.placed(p, H(n)); // re-pings of bound emotes
    clock += 10;
    sync.placed(P4, H(4));
    calls[3].resolve(got(A(4))); // evicts the least used, A(1)
    await vi.waitFor(() => expect(ready).toHaveLength(4));
    for (let i = 0; i < 10; i++) {
      clock += ANIM_TICK_MS;
      sync.tick();
    }
    expect(calls).toHaveLength(4);
    expect(sync.originalUrl(P4, H(4))).toBe(originalAnimUrl(A(4)));
  });

  it('drops a prefetched original that no longer fits without writing it', async () => {
    sync.stop();
    make({ maxBytes: ANIM_MAX_BYTES * 10, maxFiles: 2 });
    const put = vi.spyOn(cache, 'put');
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)]), peer(P3, [H(3)])];
    sync.tick(); // P2's fetch still runs; P3 takes the free slot while there is room
    calls[2].resolve(got(A(3)));
    await vi.waitFor(() => expect(ready).toHaveLength(2));

    calls[1].resolve(got(A(2))); // two bound originals fill the cap now
    await flush();
    await cache.present();
    expect(put.mock.calls.map((c) => c[0])).toEqual([A(1), A(3)]);
    expect(sync.originalUrl(P2, H(2))).toBeNull();
    sync.tick();
    expect(calls).toHaveLength(3); // parked, not retried
  });

  it('parks a prefetch that finds no room, with no back-off and no retry wait', async () => {
    sync.stop();
    make({ maxBytes: ANIM_MAX_BYTES * 10, maxFiles: 2 });
    peers = [peer(P1, [H(1)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));

    clock += 10;
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)]), peer(P3, [H(3)])];
    sync.tick(); // one bound original leaves room by the cap, so both start
    expect(calls.map((c) => c.o.req.to)).toEqual([P1, P2, P3]);
    calls[2].resolve(got(A(3))); // queued first
    calls[1].resolve(got(A(2))); // queued while A(3) is still unbound
    await flush();
    await cache.present();
    await flush();
    expect(sync.originalUrl(P3, H(3))).toBe(originalAnimUrl(A(3)));
    expect(cache.fileOf(A(3))).not.toBeNull();
    expect(sync.originalUrl(P1, H(1))).toBe(originalAnimUrl(A(1)));
    expect(sync.originalUrl(P2, H(2))).toBeNull(); // no room beside the two kept ones
    expect(ready.map((r) => r[0])).toEqual([P1, P3]);
    sync.tick();
    expect(calls).toHaveLength(3); // parked while the cache is full

    sync.memberGone(P3); // frees room: the parked prefetch starts at once, same clock
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)])];
    sync.tick();
    expect(calls).toHaveLength(4);
    expect(calls[3].o.req).toMatchObject({ to: P2, h: H(2) });
  });

  it.each([
    ['leaving', (): void => { sync.leave(); peers = []; }], // outside a room animPeers() is empty
    ['pausing', (): void => { active = false; sync.tick(); }],
    ['switching off', (): void => { active = false; sync.placed(P1, H(1)); }],
    ['losing the room key', (): void => { key = null; sync.tick(); }],
  ])('aborts every fetch and binds nothing when %s', async (_name, stop) => {
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)])];
    sync.tick();
    expect(calls).toHaveLength(2);
    stop();
    expect(calls.every((c) => c.o.signal.aborted)).toBe(true);
    await flush();
    expect(ready).toEqual([]);
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    expect(filesIn()).toEqual([]); // no original and no .tmp
    sync.tick();
    expect(calls).toHaveLength(2);
  });

  it('starts the same fetch again at once when unpaused', () => {
    peers = [peer(P1, [H(1)])];
    sync.tick();
    active = false;
    sync.tick();
    expect(calls[0].o.signal.aborted).toBe(true);
    active = true;
    sync.tick(); // same clock: a cancelled fetch waits for no retry delay
    expect(calls).toHaveLength(2);
    expect(calls[1].o.req).toMatchObject({ to: P1, h: H(1) });
  });

  it.each([
    ['leave', (): void => sync.leave()],
    ['memberGone', (): void => sync.memberGone(P1)],
    ['a pause', (): void => { active = false; }],
    ['a change of room key', (): void => { key = Buffer.alloc(32, 6); }],
  ])('binds nothing and emits nothing for a result that lands after %s', async (_name, stop) => {
    honourAbort = false;
    peers = [peer(P1, [H(1)])];
    sync.tick();
    stop();
    calls[0].resolve(got(A(1)));
    await flush();
    await cache.present(); // waits out a put, had one started
    await flush();
    active = true;
    expect(ready).toEqual([]);
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    expect(filesIn()).toEqual([]);
  });

  it('binds nothing when leaving while the original is being written', async () => {
    const put = cache.put.bind(cache);
    let writing: Promise<boolean> | null = null;
    vi.spyOn(cache, 'put').mockImplementation((...args) => {
      writing = put(...args);
      sync.leave();
      return writing;
    });
    peers = [peer(P1, [H(1)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(writing).not.toBeNull());
    await writing;
    await flush();
    expect(ready).toEqual([]);
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    // The put had begun, so the verified file may stay, unbound, for a later binding; no .tmp stays.
    expect(filesIn()).toEqual([`${A(1)}.gif`]);
  });

  it('starts no new fetch for a member once they leave the LAN route', async () => {
    peers = [peer(P1, [H(1), H(2)])];
    sync.tick();
    peers = []; // now reached over relays only
    sync.tick();
    expect(calls[0].o.signal.aborted).toBe(false); // the running fetch may finish
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    sync.tick();
    clock += ANIM_RETRY_MS[1];
    sync.tick();
    expect(calls).toHaveLength(1); // H(2) is never asked for
  });

  it('starts nothing for ten minutes after the disk refuses a write', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeFileSync(dir, 'not a folder');
    peers = [peer(P1, [H(1), H(2), H(3)]), peer(P2, [H(4), H(5)])];
    sync.tick();
    expect(calls).toHaveLength(2);
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(warn).toHaveBeenCalledTimes(1));
    await flush();
    expect(ready).toEqual([]);
    expect(sync.originalUrl(P1, H(1))).toBeNull();

    sync.tick();
    expect(calls).toHaveLength(2); // P1 has two more hashes, but nothing new starts
    expect(calls[1].o.signal.aborted).toBe(false); // the running fetch finishes normally
    calls[1].resolve(got(A(4)));
    await vi.waitFor(() => expect(cache.fileOf(A(4))).toBeNull());
    await cache.present();
    await flush();
    clock += ANIM_RETRY_MS[1];
    sync.tick();
    expect(calls).toHaveLength(2);
    expect(warn).toHaveBeenCalledTimes(1); // one log line, however many writes fail

    clock += ANIM_DISK_BACKOFF_MS;
    sync.tick();
    expect(calls).toHaveLength(4);
  });

  it('keeps fetching when a ready listener throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    sync.on('ready', () => {
      throw new Error('listener broke');
    });
    peers = [peer(P1, [H(1), H(2)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    await flush();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('ready listener'), 'listener broke');
    expect(sync.originalUrl(P1, H(1))).toBe(originalAnimUrl(A(1)));
    sync.tick();
    expect(calls).toHaveLength(2); // the slot was freed: the member's next hash starts
  });

  it('holds off a member whose TCP never connected and keeps fetching from the others', async () => {
    peers = [peer(P1, [H(1), H(2)]), peer(P2, [H(3), H(4)])];
    sync.tick();
    expect(calls.map((c) => c.o.req.h)).toEqual([H(1), H(3)]);
    calls[0].resolve({ kind: 'unreachable' });
    calls[1].resolve({ kind: 'none' });
    await flush();
    sync.tick();
    expect(calls.map((c) => c.o.req.h)).toEqual([H(1), H(3), H(4)]); // nothing more of P1's
    calls[2].resolve({ kind: 'none' });
    await flush();
    clock += ANIM_UNREACHABLE_MS - 1;
    sync.tick();
    expect(calls).toHaveLength(3);
    clock += 1;
    sync.tick();
    expect(calls.map((c) => c.o.req.h)).toEqual([H(1), H(3), H(4), H(1)]);
  });

  it('asks a member who refused again after a short wait, however often they refuse', async () => {
    peers = [peer(P1, [H(1)])];
    for (let i = 0; i < 5; i++) {
      sync.tick();
      expect(calls).toHaveLength(i + 1);
      calls[i].resolve({ kind: 'refused' });
      await flush();
      clock += ANIM_REFUSED_MS - 1;
      sync.tick();
      expect(calls).toHaveLength(i + 1);
      clock += 1;
    }
    sync.tick();
    expect(calls).toHaveLength(6);
  });

  it('asks no more for a still its owner has no original for', async () => {
    peers = [peer(P1, [H(1)])];
    sync.tick();
    calls[0].resolve({ kind: 'none' });
    await flush();
    clock += ANIM_RETRY_MS[1];
    sync.tick();
    expect(calls).toHaveLength(1);
    expect(ready).toEqual([]);
  });

  it('shows no original while inactive', async () => {
    peers = [peer(P1, [H(1)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    active = false;
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    active = true;
    expect(sync.originalUrl(P1, H(1))).toBe(originalAnimUrl(A(1)));
  });

  it('unbinds an original the cache reports evicted, and binds it again from a later header', async () => {
    peers = [peer(P1, [H(1)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));
    sync.evicted(A(1));
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    sync.tick();
    expect(calls).toHaveLength(2);
    expect(calls[1].o.have(A(1))).toBe(true); // still on disk here: the fake evict left the file
    calls[1].resolve({ kind: 'have', a: A(1) });
    await vi.waitFor(() => expect(ready).toHaveLength(2));
    expect(sync.originalUrl(P1, H(1))).toBe(originalAnimUrl(A(1)));
  });

  it('fetches a returning member again after their original was evicted', async () => {
    sync.stop();
    make({ maxBytes: ANIM_MAX_BYTES * 2, maxFiles: 1 });
    peers = [peer(P1, [H(1)])];
    sync.tick();
    calls[0].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(1));

    sync.memberGone(P1);
    expect(sync.originalUrl(P1, H(1))).toBeNull();
    peers = [peer(P2, [H(2)])];
    sync.tick();
    calls[1].resolve(got(A(2))); // one file fits: A(1), no longer bound, goes
    await vi.waitFor(() => expect(ready).toHaveLength(2));
    expect(cache.fileOf(A(1))).toBeNull();

    sync.memberGone(P2);
    peers = [peer(P1, [H(1)])];
    sync.tick();
    expect(calls).toHaveLength(3);
    expect(calls[2].o.req).toMatchObject({ to: P1, h: H(1) });
    expect(calls[2].o.have(A(1))).toBe(false);
    calls[2].resolve(got(A(1)));
    await vi.waitFor(() => expect(ready).toHaveLength(3));
    expect(ready[2]).toEqual([P1, H(1), originalAnimUrl(A(1))]);
  });

  it('aborts only the gone member\'s fetch', () => {
    peers = [peer(P1, [H(1)]), peer(P2, [H(2)])];
    sync.tick();
    sync.memberGone(P1);
    expect(calls[0].o.signal.aborted).toBe(true);
    expect(calls[1].o.signal.aborted).toBe(false);
  });
});
