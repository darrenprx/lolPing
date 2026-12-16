/** Decides which (member, still hash) original to fetch next. Pure: no timers, no I/O. */

export const ANIM_IN_FLIGHT_MAX = 2;
export const ANIM_RETRY_MS = [10_000, 60_000] as const;
/** After a member's TCP never connected, nothing is asked of them for this long, whichever still is next. */
export const ANIM_UNREACHABLE_MS = 60_000;
/** After a member closed a connection unanswered, nothing is asked of them for this long; no failure is counted. */
export const ANIM_REFUSED_MS = 10_000;

/** `id` ties a result to the exact fetch that started it; `done` ignores any other. */
export type Job = { readonly peer: string; readonly hash: string; readonly id: number };
/**
 * 'cancelled' is the coordinator's own abort: the job goes back in line with no retry counted. 'unreachable' (no
 * connection made) counts like 'failed' and also holds off the whole member. 'refused' (closed before a byte) holds off
 * the member briefly and counts nothing: an owner at capacity or over our budget must not make a still final.
 */
export type Outcome = 'bound' | 'none' | 'failed' | 'unreachable' | 'refused' | 'cancelled';

type Member = { peer: string; em: readonly string[] };

const keyOf = (peer: string, hash: string): string => `${peer}\n${hash}`;

export class AnimScheduler {
  private members: Member[] = [];
  // Orphans are fetches whose member left; they hold a slot until done but never settle anything.
  private readonly inFlight = new Map<number, { job: Job; orphan: boolean }>();
  private nextId = 0;
  private readonly boundKeys = new Set<string>();
  private readonly finalKeys = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly retryAt = new Map<string, number>();
  /** Per member: no fetch to them starts before this time. */
  private readonly memberWait = new Map<string, number>();
  private readonly wanted = new Set<string>();
  private readonly recency = new Map<string, { at: number; seq: number }>();
  private seq = 0;

  constructor(private readonly now: () => number) {}

  /** Replaces the members that may be fetched from; queued work for anyone left out is dropped. */
  update(peers: readonly { peer: string; em: readonly string[] }[]): void {
    const seen = new Set<string>();
    this.members = [];
    for (const p of peers) {
      if (seen.has(p.peer)) continue;
      seen.add(p.peer);
      this.members.push({ peer: p.peer, em: p.em });
    }
  }

  placed(peer: string, hash: string): void {
    this.recency.set(peer, { at: this.now(), seq: this.seq++ });
    const key = keyOf(peer, hash);
    // Already bound: nothing to fetch, so no want that an eviction could later turn into one.
    if (!this.boundKeys.has(key)) this.wanted.add(key);
  }

  next(cacheFull: boolean): Job[] {
    const started: Job[] = [];
    for (const m of this.ordered()) {
      if (this.inFlight.size >= ANIM_IN_FLIGHT_MAX) break;
      const t = this.now();
      if (this.memberBusy(m.peer) || t < (this.memberWait.get(m.peer) ?? 0)) continue;
      const hash = m.em.find((h) => this.fetchable(m.peer, h, t, cacheFull));
      if (hash === undefined) continue;
      const job = { peer: m.peer, hash, id: this.nextId++ };
      this.inFlight.set(job.id, { job, orphan: false });
      started.push(job);
    }
    return started;
  }

  done(job: Job, outcome: Outcome): void {
    const entry = this.inFlight.get(job.id);
    if (!entry) return;
    this.inFlight.delete(job.id);
    if (entry.orphan) return;
    const key = keyOf(job.peer, job.hash);
    // A placement is spent once its job settles: only a new placement asks again after an unbind.
    if (outcome === 'bound' || outcome === 'none') this.wanted.delete(key);
    if (outcome === 'bound') {
      this.boundKeys.add(key);
      this.failures.delete(key);
      this.retryAt.delete(key);
    } else if (outcome === 'none') {
      this.finalKeys.add(key);
    } else if (outcome === 'failed' || outcome === 'unreachable') {
      const count = (this.failures.get(key) ?? 0) + 1;
      this.failures.set(key, count);
      if (count > ANIM_RETRY_MS.length) {
        this.finalKeys.add(key);
        this.retryAt.delete(key);
      } else {
        this.retryAt.set(key, this.now() + ANIM_RETRY_MS[count - 1]);
      }
    }
    // Every other still of theirs would meet the same dead connect or refusal: back off the member, not just this still.
    if (outcome === 'unreachable') this.memberWait.set(job.peer, this.now() + ANIM_UNREACHABLE_MS);
    else if (outcome === 'refused') this.memberWait.set(job.peer, this.now() + ANIM_REFUSED_MS);
  }

  bound(peer: string, hash: string): boolean {
    return this.boundKeys.has(keyOf(peer, hash));
  }

  unbind(peer: string, hash: string): void {
    const key = keyOf(peer, hash);
    this.boundKeys.delete(key);
    this.wanted.delete(key); // an eviction never turns an old placement into a new fetch
  }

  memberGone(peer: string): void {
    const prefix = `${peer}\n`;
    for (const set of [this.boundKeys, this.finalKeys, this.wanted]) {
      for (const k of set) if (k.startsWith(prefix)) set.delete(k);
    }
    for (const map of [this.failures, this.retryAt]) {
      for (const k of map.keys()) if (k.startsWith(prefix)) map.delete(k);
    }
    this.recency.delete(peer);
    this.memberWait.delete(peer);
    for (const e of this.inFlight.values()) if (e.job.peer === peer) e.orphan = true;
  }

  reset(): void {
    this.members = [];
    this.inFlight.clear();
    this.boundKeys.clear();
    this.finalKeys.clear();
    this.failures.clear();
    this.retryAt.clear();
    this.wanted.clear();
    this.recency.clear();
    this.memberWait.clear();
  }

  /** Most recent placer first (call order breaks same-time ties), then the rest in update order. */
  private ordered(): Member[] {
    const placed = this.members.filter((m) => this.recency.has(m.peer));
    const rest = this.members.filter((m) => !this.recency.has(m.peer));
    placed.sort((a, b) => {
      const ra = this.recency.get(a.peer) ?? { at: 0, seq: 0 };
      const rb = this.recency.get(b.peer) ?? { at: 0, seq: 0 };
      return rb.at - ra.at || rb.seq - ra.seq;
    });
    return [...placed, ...rest];
  }

  private memberBusy(peer: string): boolean {
    for (const e of this.inFlight.values()) if (!e.orphan && e.job.peer === peer) return true;
    return false;
  }

  private running(key: string): boolean {
    for (const e of this.inFlight.values()) if (!e.orphan && keyOf(e.job.peer, e.job.hash) === key) return true;
    return false;
  }

  private fetchable(peer: string, hash: string, t: number, cacheFull: boolean): boolean {
    const key = keyOf(peer, hash);
    if (this.boundKeys.has(key) || this.finalKeys.has(key) || this.running(key)) return false;
    if (cacheFull && !this.wanted.has(key)) return false;
    return t >= (this.retryAt.get(key) ?? 0);
  }
}
