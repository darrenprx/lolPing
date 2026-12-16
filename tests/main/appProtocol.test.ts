import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_SCHEME, registerAppScheme, resolveEmoteFile, resolveOriginalFile, serveAppScheme } from '../../src/main/appProtocol';

const { registered, handler, fetched } = vi.hoisted(() => ({
  registered: [] as unknown[],
  handler: { fn: null as ((req: { url: string }) => Promise<Response> | Response) | null },
  fetched: [] as string[],
}));

vi.mock('electron', () => ({
  net: {
    fetch: async (url: string) => {
      fetched.push(url);
      return new Response('bytes');
    },
  },
  protocol: {
    registerSchemesAsPrivileged: (schemes: unknown[]) => registered.push(...schemes),
    handle: (_scheme: string, fn: (req: { url: string }) => Promise<Response> | Response) => {
      handler.fn = fn;
    },
  },
}));

const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'lolping-proto-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  fetched.length = 0;
});

const A64 = 'a'.repeat(64);
const A32 = 'a'.repeat(32);

describe('registerAppScheme', () => {
  it('lets the overlay fetch an imported emote sound from lolping://emotes, another origin', () => {
    registerAppScheme();
    expect(registered).toEqual([
      { scheme: APP_SCHEME, privileges: expect.objectContaining({ standard: true, supportFetchAPI: true, corsEnabled: true }) },
    ]);
  });
});

describe('resolveOriginalFile', () => {
  it('finds a 64-hex original as .gif or .webp in the folder, and nothing else', () => {
    const dir = tmp();
    writeFileSync(join(dir, `${A64}.gif`), 'x');
    writeFileSync(join(dir, `${'b'.repeat(64)}.webp`), 'x');
    writeFileSync(join(dir, `${A32}.gif`), 'x');
    writeFileSync(join(dir, `${'c'.repeat(64)}.png`), 'x');
    expect(resolveOriginalFile(dir, `/${A64}.anim`)).toBe(join(dir, `${A64}.gif`));
    expect(resolveOriginalFile(dir, `/${'b'.repeat(64)}.anim`)).toBe(join(dir, `${'b'.repeat(64)}.webp`));
    expect(resolveOriginalFile(dir, `/${'c'.repeat(64)}.anim`)).toBeNull();
    expect(resolveOriginalFile(dir, `/${A32}.anim`)).toBeNull(); // a 32-hex name is an imported emote, not an original
    expect(resolveOriginalFile(dir, `/${A64}.webp`)).toBeNull();
    expect(resolveOriginalFile(dir, `/../${A64}.anim`)).toBeNull();
  });
});

describe('serveAppScheme', () => {
  const serve = (emoteDir: string, animDir: string): ((url: string) => Promise<Response> | Response) => {
    serveAppScheme({ rendererRoot: null, emoteDirs: () => [emoteDir], animCacheDir: animDir });
    return (url) => (handler.fn as NonNullable<typeof handler.fn>)({ url });
  };

  it('serves a 64-hex .anim only from the anim cache folder, with no-store, and 404s a 32-hex name there', async () => {
    const emotes = tmp();
    const anim = tmp();
    writeFileSync(join(anim, `${A64}.gif`), 'x');
    writeFileSync(join(anim, `${A32}.anim.gif`), 'x');
    writeFileSync(join(emotes, `${'b'.repeat(64)}.gif`), 'x');
    const get = serve(emotes, anim);
    const ok = await get(`lolping://emotes/${A64}.anim`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get('Cache-Control')).toBe('no-store');
    expect(fetched).toHaveLength(1);
    expect((await get(`lolping://emotes/${A32}.anim`)).status).toBe(404);
    expect((await get(`lolping://emotes/${'b'.repeat(64)}.anim`)).status).toBe(404); // not in the cache folder
  });

  it('keeps serving 32-hex names from the emote folders', async () => {
    const emotes = tmp();
    writeFileSync(join(emotes, `${A32}.webp`), 'x');
    const get = serve(emotes, tmp());
    expect((await get(`lolping://emotes/${A32}.webp`)).status).toBe(200);
    expect(resolveEmoteFile([emotes], `/${A32}.webp`)).toBe(join(emotes, `${A32}.webp`));
  });
});
