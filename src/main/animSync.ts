import { EventEmitter } from 'node:events';
import { ANIM_MAX_BYTES, originalAnimUrl } from '../shared/emotes';
import type { AnimCache } from './animCache';
import type { fetchOriginal } from './animClient';
import { AnimScheduler, type Job, type Outcome } from './animScheduler';
import type { AnimPeer } from './roomManager';

export const ANIM_TICK_MS = 2000;
/** After the cache refuses a write, no new fetch starts for this long: a full or locked disk gets no retry storm. */
export const ANIM_DISK_BACKOFF_MS = 10 * 60_000;

export interface AnimSyncDeps {
  now(): number;
  /** In a room, not paused, and both Show friends' custom emotes and the emotes feature on. */
  active(): boolean;
  /** Members we may fetch originals from right now: they serve them and are reached over the LAN. */
  peers(): AnimPeer[];
  selfId(): string;
  /** The room's anim key; null outside a room. */
  key(): Buffer | null;
  randomBytes(n: number): Uint8Array;
  /** Our own original for this still, memoised by file mtime. */
  own(hash: string): { a: string; url: string } | null;
  fetch: typeof fetchOriginal;
  cache: AnimCache;
  port: number;
}

interface Running {
  job: Job;
  ctrl: AbortController;
  /** The room key the fetch started with: a result sealed for another room binds nothing. */
  key: Buffer;
  /** Handed out while bound originals filled the cache, so a placement asked for it: it may evict them. */
  underPressure: boolean;
}

interface Binding {
  peer: string;
  hash: string;
  url: string;
  /** The cached original it points at; null for our own file, which the cache doesn't hold. */
  cached: string | null;
}

const keyOf = (peer: string, hash: string): string => `${peer}\n${hash}`;

/**
 * Fetches friends' animated originals ahead of time and remembers which original belongs to which (member, still).
 * Emits 'ready' (peer, hash, url) when a binding is made, so a still already on screen can switch to its animation.
 */
export class AnimSync extends EventEmitter {
  private readonly scheduler: AnimScheduler;
  private readonly running = new Map<number, Running>();
  private readonly bindings = new Map<string, Binding>();
  /** Originals whose put is queued or writing, by count: an earlier put must not evict them before they bind. */
  private readonly pending = new Map<string, number>();
  private diskBackoffUntil = 0;
  private readonly timer: NodeJS.Timeout;

  constructor(private readonly deps: AnimSyncDeps) {
    super();
    this.scheduler = new AnimScheduler(deps.now);
    this.timer = setInterval(() => this.tick(), ANIM_TICK_MS);
    this.timer.unref();
  }

  tick(): void {
    try {
      const key = this.deps.key();
      if (!this.deps.active() || !key) {
        for (const run of [...this.running.values()]) this.cancel(run);
        this.scheduler.update([]);
        return;
      }
      const peers = this.deps.peers();
      this.scheduler.update(peers);
      if (this.deps.now() < this.diskBackoffUntil) return;
      const byId = new Map(peers.map((p) => [p.peer, p]));
      const cacheFull = !this.deps.cache.roomFor(ANIM_MAX_BYTES, this.keepSet());
      for (const job of this.scheduler.next(cacheFull)) {
        const p = byId.get(job.peer);
        if (p) this.start(job, p, key, cacheFull);
        else this.scheduler.done(job, 'cancelled');
      }
    } catch (err) {
      console.warn('[emotes] animated original sync failed:', (err as Error).message);
    }
  }

  /** A member placed one of their emotes: its original goes first, even under cache pressure. */
  placed(peer: string, hash: string): void {
    this.scheduler.placed(peer, hash);
    this.tick();
  }

  memberGone(peer: string): void {
    for (const run of [...this.running.values()]) if (run.job.peer === peer) this.cancel(run);
    this.scheduler.memberGone(peer);
    for (const [k, b] of this.bindings) if (b.peer === peer) this.bindings.delete(k);
  }

  /** The cache dropped `a`: whoever it was bound to is fetched again when next due. */
  evicted(a: string): void {
    for (const [k, b] of this.bindings) {
      if (b.cached !== a) continue;
      this.scheduler.unbind(b.peer, b.hash);
      this.bindings.delete(k);
    }
  }

  leave(): void {
    for (const run of [...this.running.values()]) this.cancel(run);
    this.scheduler.reset();
    this.bindings.clear();
  }

  /** The original bound to this member's still, or null; nothing is shown from originals while inactive. */
  originalUrl(peer: string, hash: string): string | null {
    if (!this.deps.active()) return null;
    const b = this.bindings.get(keyOf(peer, hash));
    if (!b) return null;
    if (b.cached) this.deps.cache.touch(b.cached); // an original on screen counts as used
    return b.url;
  }

  stop(): void {
    this.leave();
    clearInterval(this.timer);
  }

  private start(job: Job, p: AnimPeer, key: Buffer, underPressure: boolean): void {
    const run: Running = { job, ctrl: new AbortController(), key, underPressure };
    this.running.set(job.id, run);
    try {
      const req = {
        v: 1 as const,
        to: p.peer,
        from: this.deps.selfId(),
        h: job.hash,
        n: Buffer.from(this.deps.randomBytes(16)).toString('base64'),
      };
      const own = this.deps.own(job.hash);
      const have = (a: string): boolean => this.deps.cache.fileOf(a) !== null || own?.a === a;
      const fetching = this.deps.fetch({
        host: p.ip, port: this.deps.port, key, req, owner: p.pk, have, signal: run.ctrl.signal,
      });
      this.settle(run, fetching).then(
        (binding) => {
          try {
            if (binding) this.announce(binding);
          } catch (err) {
            console.warn('[emotes] animated original announce failed:', (err as Error).message);
          }
        },
        (err: unknown) => {
          console.warn('[emotes] animated original fetch failed:', (err as Error).message);
          this.finish(run, 'failed');
        },
      );
    } catch (err) {
      console.warn('[emotes] animated original fetch failed:', (err as Error).message);
      this.finish(run, 'failed');
    }
  }

  /** Runs one fetch to its end; returns the binding it made, if any. */
  private async settle(run: Running, fetching: ReturnType<typeof fetchOriginal>): Promise<Binding | null> {
    const result = await fetching;
    if (!this.current(run)) return null;
    if (result.kind === 'none' || result.kind === 'failed' || result.kind === 'unreachable') {
      this.finish(run, result.kind);
      return null;
    }
    if (result.kind === 'got') {
      const { a } = result;
      const keep = run.underPressure ? new Set(this.pending.keys()) : this.keepSet();
      keep.delete(a); // its own put may still find no room for it
      // A prefetch with no room waits parked for a placement or free space: no write, no retry counted.
      if (!run.underPressure && !this.deps.cache.roomFor(result.bytes.length, keep)) {
        this.finish(run, 'cancelled');
        return null;
      }
      const failedBefore = this.deps.cache.failedWrites;
      this.pending.set(a, (this.pending.get(a) ?? 0) + 1);
      let stored: boolean;
      try {
        stored = await this.deps.cache.put(a, result.fmt, result.bytes, keep);
      } finally {
        const left = (this.pending.get(a) ?? 1) - 1;
        if (left > 0) this.pending.set(a, left);
        else this.pending.delete(a);
      }
      // Only the disk refusing backs off; a put that evicted itself found no room, like the check above.
      const diskError = this.deps.cache.failedWrites > failedBefore;
      if (diskError) this.diskBackoffUntil = this.deps.now() + ANIM_DISK_BACKOFF_MS;
      if (!this.current(run)) return null;
      if (!stored) {
        this.finish(run, diskError || run.underPressure ? 'failed' : 'cancelled');
        return null;
      }
    }
    return this.bind(run, result.a);
  }

  /** Still ours and still wanted: a result that outlives a leave, memberGone, pause or room change binds nothing. */
  private current(run: Running): boolean {
    if (this.running.get(run.job.id) !== run) return false;
    const key = this.deps.key();
    if (this.deps.active() && key && key.equals(run.key)) return true;
    this.cancel(run);
    return false;
  }

  private bind(run: Running, a: string): Binding | null {
    const { peer, hash } = run.job;
    const own = this.deps.own(hash);
    let binding: Binding;
    if (own?.a === a) binding = { peer, hash, url: own.url, cached: null };
    else if (this.deps.cache.fileOf(a) !== null) {
      this.deps.cache.touch(a);
      binding = { peer, hash, url: originalAnimUrl(a), cached: a };
    } else {
      this.finish(run, 'failed'); // evicted between the header and now
      return null;
    }
    this.bindings.set(keyOf(peer, hash), binding);
    this.finish(run, 'bound');
    return binding;
  }

  /** Emitted apart from the fetch, so a throwing listener is neither a failed fetch nor a held slot. */
  private announce(b: Binding): void {
    if (this.bindings.get(keyOf(b.peer, b.hash)) !== b || !this.deps.active()) return;
    try {
      this.emit('ready', b.peer, b.hash, b.url);
    } catch (err) {
      console.warn('[emotes] animated original ready listener failed:', (err as Error).message);
    }
  }

  private cancel(run: Running): void {
    this.running.delete(run.job.id);
    run.ctrl.abort();
    this.scheduler.done(run.job, 'cancelled');
  }

  private finish(run: Running, outcome: Outcome): void {
    if (this.running.get(run.job.id) !== run) return;
    this.running.delete(run.job.id);
    this.scheduler.done(run.job, outcome);
  }

  /** Every cached original bound to a member or still being written: prefetch must not evict them. */
  private keepSet(): Set<string> {
    const keep = new Set<string>(this.pending.keys());
    for (const b of this.bindings.values()) if (b.cached) keep.add(b.cached);
    return keep;
  }
}
