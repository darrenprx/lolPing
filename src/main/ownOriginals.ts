import { stat } from 'node:fs/promises';
import { join } from 'node:path';
import { customAnimUrl } from '../shared/emotes';
import { sha256Hex } from './animServer';
import { readOriginal } from './emoteLibrary';

interface Known {
  mtimeMs: number;
  size: number;
  a: string;
}

/**
 * The SHA-256 of our own imported originals, so a friend's identical original binds to our file without a download.
 * `get` only reads what `warm` worked out: it runs inside socket handlers, where hashing a 5 MB file would stall the app.
 */
export class OwnOriginals {
  private readonly known = new Map<string, Known>();
  private wanted = new Set<string>();

  constructor(private readonly dir: string) {}

  /** Our original for this still and its URL, once hashed; null before that, or when it isn't one of ours. */
  get(hash: string): { a: string; url: string } | null {
    const k = this.known.get(hash);
    return k ? { a: k.a, url: customAnimUrl(hash) } : null;
  }

  /** Our animated emotes now: hashes the new and changed ones, one at a time, and forgets the rest. */
  async warm(hashes: readonly string[]): Promise<void> {
    this.wanted = new Set(hashes);
    for (const h of [...this.known.keys()]) if (!this.wanted.has(h)) this.known.delete(h);
    // One at a time, so at most one 5 MB original is in memory for this.
    for (const h of hashes) await this.refresh(h).catch(() => this.known.delete(h));
  }

  private async refresh(hash: string): Promise<void> {
    const file = await this.statOriginal(hash);
    const k = this.known.get(hash);
    if (file && k && k.mtimeMs === file.mtimeMs && k.size === file.size) return;
    const orig = file ? await readOriginal(this.dir, hash) : null;
    const a = orig ? await sha256Hex(orig.bytes) : null;
    if (!this.wanted.has(hash)) return; // removed while it was hashed
    if (file && a) this.known.set(hash, { mtimeMs: file.mtimeMs, size: file.size, a });
    else this.known.delete(hash);
  }

  private async statOriginal(hash: string): Promise<{ mtimeMs: number; size: number } | null> {
    for (const fmt of ['gif', 'webp'] as const) {
      try {
        const s = await stat(join(this.dir, `${hash}.anim.${fmt}`));
        if (s.isFile()) return { mtimeMs: s.mtimeMs, size: s.size };
      } catch {
        // none in this format
      }
    }
    return null;
  }
}
