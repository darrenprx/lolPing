import { mkdir, readdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AnimFmt } from './animWire';
import { renameWithRetry } from './settingsStore';

/** At most this many bytes and files of friends' animated originals are kept; the rest is evicted least recently used first. */
export const ANIM_CACHE_MAX_BYTES = 100 * 1024 * 1024;
export const ANIM_CACHE_MAX_FILES = 200;
/** A crashed put leaves a `.tmp` behind; a live one owns its file for a moment, so only tmp this old is swept. */
const STALE_TMP_MS = 5 * 60_000;
const NAME_RE = /^([0-9a-f]{64})\.(gif|webp)$/;
const HASH_RE = /^[0-9a-f]{64}$/;

interface Entry {
  fmt: AnimFmt;
  size: number;
  at: number;
}

/** Owns `<settings folder>/emote-anim-cache/`: verified originals that arrived over the LAN, capped, evicted by last use. */
export class AnimCache {
  /**
   * What is on disk, in use order (oldest first), so a tie on `at` goes to the newer use.
   * `at` is the time of the last put or touch (the file's mtime after a launch).
   */
  private entries = new Map<string, Entry>();
  /** Set after the first write failure, so the log says so once: originals stay unavailable and the still keeps showing. */
  private broken = false;
  private diskFailures = 0;
  /** Puts and sweeps run one at a time: they share tmp names and evict from a snapshot of the index. */
  private queue: Promise<unknown> = Promise.resolve();
  private tmpSeq = 0;

  constructor(
    private readonly dir: string,
    private readonly now: () => number,
    private readonly onEvict: (a: string) => void,
    private readonly limits: { maxBytes: number; maxFiles: number } = {
      maxBytes: ANIM_CACHE_MAX_BYTES,
      maxFiles: ANIM_CACHE_MAX_FILES
    }
  ) {}

  /** Reads what earlier sessions left behind, drops old temp files and applies the caps. Run once at launch. */
  present(): Promise<void> {
    return this.serial(() => this.load());
  }

  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.queue.then(job, job);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<void> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch {
      return; // nothing cached yet, or the folder can't be read: empty until a put succeeds
    }
    const found: Array<[string, Entry]> = [];
    for (const name of names) {
      const m = NAME_RE.exec(name);
      const tmp = name.endsWith('.tmp');
      if (!m && !tmp) continue;
      try {
        const s = await stat(join(this.dir, name));
        if (m) found.push([m[1], { fmt: m[2] as AnimFmt, size: s.size, at: s.mtimeMs }]);
        else if (this.now() - s.mtimeMs > STALE_TMP_MS) await rm(join(this.dir, name), { force: true }).catch(() => undefined);
      } catch {
        // gone between readdir and stat: it is no longer served either
      }
    }
    found.sort((x, y) => x[1].at - y[1].at);
    this.entries = new Map(found);
    await this.evict(new Set());
  }

  /** Puts the disk refused so far; a put that only found no room doesn't count. */
  get failedWrites(): number {
    return this.diskFailures;
  }

  /** Full path of the cached original, or null when there is none. */
  fileOf(a: string): string | null {
    const e = this.entries.get(a);
    return e ? join(this.dir, `${a}.${e.fmt}`) : null;
  }

  /** An original was shown: it counts as the most recently used. */
  touch(a: string): void {
    const e = this.entries.get(a);
    if (!e) return;
    this.use(a, e);
    const at = new Date(this.now());
    // Recency has to survive a relaunch, which rebuilds the index from mtimes.
    void utimes(join(this.dir, `${a}.${e.fmt}`), at, at).catch(() => undefined);
  }

  /** True when `size` more bytes fit beside everything in `keep`, so a put would not need to evict a bound original. */
  roomFor(size: number, keep: ReadonlySet<string>): boolean {
    let bytes = size;
    let count = 1;
    for (const a of keep) {
      const e = this.entries.get(a);
      if (!e) continue;
      bytes += e.size;
      count++;
    }
    return bytes <= this.limits.maxBytes && count <= this.limits.maxFiles;
  }

  /**
   * Stores an original that has already been verified against its hash and header. False when the disk refused, or
   * when the caps and `keep` left no room, so it was evicted again at once.
   */
  put(a: string, fmt: AnimFmt, bytes: Uint8Array, keep: ReadonlySet<string>): Promise<boolean> {
    if (!HASH_RE.test(a)) return Promise.resolve(false);
    return this.serial(() => this.store(a, fmt, bytes, keep));
  }

  private async store(a: string, fmt: AnimFmt, bytes: Uint8Array, keep: ReadonlySet<string>): Promise<boolean> {
    const tmp = join(this.dir, `${a}.${fmt}.${this.tmpSeq++}.tmp`);
    try {
      await mkdir(this.dir, { recursive: true });
      await writeFile(tmp, bytes);
      await renameWithRetry(tmp, join(this.dir, `${a}.${fmt}`));
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined);
      this.diskFailures++;
      if (!this.broken) {
        this.broken = true;
        console.warn('[emotes] animated original cache unavailable:', (err as Error).message);
      }
      return false;
    }
    const old = this.entries.get(a);
    if (old && old.fmt !== fmt) await rm(join(this.dir, `${a}.${old.fmt}`), { force: true }).catch(() => undefined);
    this.use(a, { fmt, size: bytes.length, at: 0 });
    await this.evict(keep);
    return this.fileOf(a) !== null; // false when the caps and keep left no room for it
  }

  private use(a: string, e: Entry): void {
    this.entries.delete(a);
    this.entries.set(a, { fmt: e.fmt, size: e.size, at: this.now() });
  }

  /** Brings the cache under both caps, least recently used first, skipping anything in `keep`. */
  private async evict(keep: ReadonlySet<string>): Promise<void> {
    let bytes = 0;
    for (const e of this.entries.values()) bytes += e.size;
    const byUse = [...this.entries].sort((x, y) => x[1].at - y[1].at);
    for (const [a, e] of byUse) {
      if (this.entries.size <= this.limits.maxFiles && bytes <= this.limits.maxBytes) break;
      if (keep.has(a)) continue;
      this.entries.delete(a); // fileOf() says no at once, before the file is gone
      bytes -= e.size;
      await rm(join(this.dir, `${a}.${e.fmt}`), { force: true }).catch(() => undefined);
      this.onEvict(a);
    }
  }
}
