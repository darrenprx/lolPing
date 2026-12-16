import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OwnOriginals } from '../../src/main/ownOriginals';
import { customAnimUrl } from '../../src/shared/emotes';

const H = 'ab'.repeat(16);
const H2 = 'cd'.repeat(16);
/** A GIF header the import checks accept, then `fill` up to `total` bytes. */
const gif = (total = 2000, fill = 7): Uint8Array => {
  const out = new Uint8Array(total).fill(fill);
  out.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 200, 0, 200, 0, 0xf7, 0, 0]);
  return out;
};
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
const made: string[] = [];
const folder = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'lolping-own-'));
  made.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('OwnOriginals', () => {
  it('knows nothing until warmed, then the original\'s SHA-256 and its URL', async () => {
    const dir = folder();
    const g = gif();
    writeFileSync(join(dir, `${H}.anim.gif`), g);
    const own = new OwnOriginals(dir);
    expect(own.get(H)).toBeNull();
    await own.warm([H]);
    expect(own.get(H)).toEqual({ a: sha(g), url: customAnimUrl(H) });
  });

  it('hashes again once the file changes size or time', async () => {
    const dir = folder();
    const file = join(dir, `${H}.anim.gif`);
    writeFileSync(file, gif());
    const own = new OwnOriginals(dir);
    await own.warm([H]);
    const bigger = gif(3000, 9);
    writeFileSync(file, bigger);
    await own.warm([H]);
    expect(own.get(H)?.a).toBe(sha(bigger));
    const same = gif(3000, 5);
    writeFileSync(file, same);
    utimesSync(file, new Date(2030, 0, 1), new Date(2030, 0, 1));
    await own.warm([H]);
    expect(own.get(H)?.a).toBe(sha(same));
  });

  it('forgets an original whose file is gone, and emotes no longer ours', async () => {
    const dir = folder();
    writeFileSync(join(dir, `${H}.anim.gif`), gif());
    writeFileSync(join(dir, `${H2}.anim.gif`), gif(2500));
    const own = new OwnOriginals(dir);
    await own.warm([H, H2]);
    rmSync(join(dir, `${H}.anim.gif`));
    await own.warm([H]);
    expect(own.get(H)).toBeNull();
    expect(own.get(H2)).toBeNull();
  });

  it('knows nothing of a file that fails the import checks', async () => {
    const dir = folder();
    writeFileSync(join(dir, `${H}.anim.gif`), new Uint8Array(500).fill(1));
    const own = new OwnOriginals(dir);
    await own.warm([H]);
    expect(own.get(H)).toBeNull();
  });
});
