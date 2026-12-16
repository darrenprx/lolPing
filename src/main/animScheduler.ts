/** Decides which (member, still hash) original to fetch next. Pure: no timers, no I/O. */

export const ANIM_IN_FLIGHT_MAX = 2;
export const ANIM_RETRY_MS = [10_000, 60_000] as const;

export type Job = { peer: string; hash: string };
/** 'cancelled' is the coordinator's own abort: the job goes back in line with no retry counted. */
export type Outcome = 'bound' | 'none' | 'failed' | 'cancelled';

type Member = { peer: string; em: readonly string[] };

const keyOf = (peer: string, hash: string): string => `${peer}\n${hash}`;

export class AnimScheduler {
  private members: Member[] = [];
  private readonly inFlight = new Map<string, Job>();
  private readonly boundKeys = new Set<string>();
  private readonly finalKeys = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly retryAt = new Map<string, number>();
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
    this.wanted.add(keyOf(peer, hash));
  }

  next(cacheFull: boolean): Job[] {
    const started: Job[] = [];
    for (const m of this.ordered()) {
      if (this.inFlight.size >= ANIM_IN_FLIGHT_MAX) break;
      if (this.memberBusy(m.peer)) continue;
      const t = this.now();
      const hash = m.em.find((h) => this.fetchable(m.peer, h, t, cacheFull));
      if (hash === undefined) continue;
      const job = { peer: m.peer, hash };
      this.inFlight.set(keyOf(m.peer, hash), job);
      started.push(job);
    }
    return started;
  }

  done(job: Job, outcome: Outcome): void {
    const key = keyOf(job.peer, job.hash);
    // A job from before memberGone/reset must not bring state back.
    if (!this.inFlight.delete(key)) return;
    if (outcome === 'bound') {
      this.boundKeys.add(key);
      this.failures.delete(key);
      this.retryAt.delete(key);
    } else if (outcome === 'none') {
      this.finalKeys.add(key);
    } else if (outcome === 'failed') {
      const count = (this.failures.get(key) ?? 0) + 1;
      this.failures.set(key, count);
      if (count > ANIM_RETRY_MS.length) {
        this.finalKeys.add(key);
        this.retryAt.delete(key);
      } else {
        this.retryAt.set(key, this.now() + ANIM_RETRY_MS[count - 1]);
      }
    }
  }

  bound(peer: string, hash: string): boolean {
    return this.boundKeys.has(keyOf(peer, hash));
  }

  unbind(peer: string, hash: string): void {
    this.boundKeys.delete(keyOf(peer, hash));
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
  }

  /** Most recent placer first (call order breaks same-time ties), then the rest in update order. */
  private ordered(): Member[] {
    const placed = this.members.filter((m) => this.recency.has(m.peer));
    const rest = this.members.filter((m) => !this.recency.has(m.peer));
    placed.sort((a, b) => {
      const ra = this.recency.get(a.peer);
      const rb = this.recency.get(b.peer);
      if (!ra || !rb) return 0;
      return rb.at - ra.at || rb.seq - ra.seq;
    });
    return [...placed, ...rest];
  }

  private memberBusy(peer: string): boolean {
    for (const job of this.inFlight.values()) if (job.peer === peer) return true;
    return false;
  }

  private fetchable(peer: string, hash: string, t: number, cacheFull: boolean): boolean {
    const key = keyOf(peer, hash);
    if (this.boundKeys.has(key) || this.finalKeys.has(key) || this.inFlight.has(key)) return false;
    if (cacheFull && !this.wanted.has(key)) return false;
    return t >= (this.retryAt.get(key) ?? 0);
  }
}
