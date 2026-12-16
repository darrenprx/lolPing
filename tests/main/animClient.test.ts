import { createHash } from 'node:crypto';
import { connect, createServer, Socket, type Server } from 'node:net';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CONNECT_TIMEOUT_MS, fetchOriginal, REFUSED_WITHIN_MS, type FetchResult } from '../../src/main/animClient';
import { AnimServer, type AnimServerDeps } from '../../src/main/animServer';
import {
  ANIM_DATA_BYTES, encodeFrame, headerSignedBytes, type AnimFmt, type AnimRequest, type UnsignedHeader,
} from '../../src/main/animWire';
import { deriveRoomKeys, makeIdentity, peerIdOf, publicKeyOf, sealFrame, signBody } from '../../src/main/roomCrypto';

const LOOPBACK = '127.0.0.1';
const owner = makeIdentity(Buffer.alloc(32, 1));
const stranger = makeIdentity(Buffer.alloc(32, 2));
const OWNER = peerIdOf(owner.pk);
const FRIEND = '0123456789abcdef';
const H = 'ab'.repeat(16);
const nonce = (n: number): string => Buffer.alloc(16, n).toString('base64');
const ownerKey = (() => {
  const k = publicKeyOf(owner.pk);
  if (!k) throw new Error('bad test key');
  return k;
})();

let key: Buffer;
beforeAll(async () => {
  key = (await deriveRoomKeys('0000000000')).animKey; // scrypt is slow: once per file
});

const le16 = (n: number): number[] => [n & 0xff, (n >> 8) & 0xff];

/** A GIF that passes the import checks: an 8 x 8 screen with no frames, then zero padding up to `size`. */
const gif = (size: number): Buffer => {
  const b = Buffer.alloc(size);
  Buffer.from([...Buffer.from('GIF89a', 'latin1'), ...le16(8), ...le16(8), 0, 0, 0, 0x3b]).copy(b);
  return b;
};
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

const req = (over: Partial<AnimRequest> = {}): AnimRequest => ({ v: 1, to: OWNER, from: FRIEND, h: H, n: nonce(7), ...over });

async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

const servers: Server[] = [];
const animServers: AnimServer[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
  for (const s of animServers.splice(0)) s.stop();
});

/** A bad owner: on every connection it runs `script`, then leaves the socket open. */
async function fake(script: (sock: Socket) => void): Promise<{ port: number; socks: Socket[] }> {
  const socks: Socket[] = [];
  const server = createServer((sock) => {
    sock.on('error', () => undefined);
    sock.resume(); // so the client's close is seen as an end
    socks.push(sock);
    script(sock);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, LOOPBACK, resolve));
  const address = server.address();
  if (typeof address !== 'object' || !address) throw new Error('no port');
  return { port: address.port, socks };
}

const send = (sock: Socket, plain: Uint8Array): void => void sock.write(encodeFrame(sealFrame(key, plain)));

/** A header JSON for `unsigned`, signed by `who` for `forReq`. */
function header(unsigned: UnsignedHeader, forReq: AnimRequest = req(), who = owner): Buffer {
  return Buffer.from(JSON.stringify({ ...unsigned, sg: signBody(who, headerSignedBytes(unsigned, forReq)) }));
}

/** An honest header and data frames for `bytes`; `a` and `fmt` can be bent. */
function answer(sock: Socket, bytes: Uint8Array, over: { a?: string; fmt?: AnimFmt; size?: number } = {}): void {
  send(sock, header({ h: H, a: over.a ?? sha(bytes), size: over.size ?? bytes.length, fmt: over.fmt ?? 'gif' }));
  for (let at = 0; at < bytes.length; at += ANIM_DATA_BYTES) send(sock, bytes.subarray(at, at + ANIM_DATA_BYTES));
}

const get = (
  port: number, over: Partial<Parameters<typeof fetchOriginal>[0]> = {}, signal = new AbortController().signal,
): Promise<FetchResult> =>
  fetchOriginal({ host: LOOPBACK, port, key, req: req(), owner: ownerKey, have: () => false, signal, timeoutMs: 4000, ...over });

describe('fetchOriginal', () => {
  it('gets an original that hashes to a and passes the import checks', async () => {
    const bytes = gif(ANIM_DATA_BYTES * 2 + 123); // three data frames
    const deps: AnimServerDeps = {
      now: Date.now,
      key: () => key,
      selfId: () => OWNER,
      membersAt: () => [FRIEND],
      announced: () => [H],
      original: async () => ({ bytes, fmt: 'gif' }),
      sign: (b) => signBody(owner, b),
    };
    const server = new AnimServer(deps, { host: LOOPBACK, port: 0 });
    animServers.push(server);
    expect(await server.start()).toBe(true);
    const result = await get(server.port ?? 0);
    expect(result.kind).toBe('got');
    if (result.kind !== 'got') return;
    expect(result.a).toBe(sha(bytes));
    expect(result.fmt).toBe('gif');
    expect(Buffer.from(result.bytes).equals(bytes)).toBe(true);
  });

  it('returns have without reading data when the cache already holds a', async () => {
    const bytes = gif(ANIM_DATA_BYTES + 10);
    const { port, socks } = await fake((sock) => answer(sock, bytes));
    const asked: string[] = [];
    const result = await get(port, { have: (a) => (asked.push(a), true) });
    expect(result).toEqual({ kind: 'have', a: sha(bytes) });
    expect(asked).toEqual([sha(bytes)]);
    await until(() => socks.every((s) => s.destroyed)); // the client closed instead of reading on
  });

  it('returns none for a signed none', async () => {
    const { port } = await fake((sock) => send(sock, header({ h: H, none: true })));
    expect(await get(port)).toEqual({ kind: 'none' });
  });

  it('fails on a header signed by another key, or for another nonce', async () => {
    const bytes = gif(500);
    const a = sha(bytes);
    const unsigned: UnsignedHeader = { h: H, a, size: bytes.length, fmt: 'gif' };
    const wrongKey = await fake((sock) => send(sock, header(unsigned, req(), stranger)));
    expect(await get(wrongKey.port)).toEqual({ kind: 'failed' });
    const wrongNonce = await fake((sock) => send(sock, header(unsigned, req({ n: nonce(8) }))));
    expect(await get(wrongNonce.port)).toEqual({ kind: 'failed' });
    const wrongFriend = await fake((sock) => send(sock, header(unsigned, req({ from: OWNER }))));
    expect(await get(wrongFriend.port)).toEqual({ kind: 'failed' });
    const noneWrongNonce = await fake((sock) => send(sock, header({ h: H, none: true }, req({ n: nonce(8) }))));
    expect(await get(noneWrongNonce.port)).toEqual({ kind: 'failed' });
  });

  it('fails on a signed answer for a different still hash', async () => {
    const { port } = await fake((sock) => send(sock, header({ h: 'cd'.repeat(16), none: true }, req({ h: 'cd'.repeat(16) }))));
    expect(await get(port)).toEqual({ kind: 'failed' });
  });

  it('fails on more bytes than size, a hash mismatch, or a non-image', async () => {
    const bytes = gif(1000);
    const over = await fake((sock) => {
      send(sock, header({ h: H, a: sha(bytes), size: 500, fmt: 'gif' }));
      send(sock, bytes.subarray(0, 400));
      send(sock, bytes.subarray(400, 800));
    });
    expect(await get(over.port)).toEqual({ kind: 'failed' });
    await until(() => over.socks.every((s) => s.destroyed));

    const wrongHash = await fake((sock) => answer(sock, bytes, { a: sha(Buffer.from('other')) }));
    expect(await get(wrongHash.port)).toEqual({ kind: 'failed' });

    const text = Buffer.from('not an image at all, but signed and hashed honestly');
    const notImage = await fake((sock) => answer(sock, text));
    expect(await get(notImage.port)).toEqual({ kind: 'failed' });
  });

  it('fails when fmt does not match the bytes, or size is 0', async () => {
    const bytes = gif(500);
    const wrongFmt = await fake((sock) => answer(sock, bytes, { fmt: 'webp' }));
    expect(await get(wrongFmt.port)).toEqual({ kind: 'failed' });
    const empty = await fake((sock) => answer(sock, bytes, { size: 0 }));
    expect(await get(empty.port)).toEqual({ kind: 'failed' });
  });

  it('fails on a frame that does not open, is not JSON, or has no data after a header', async () => {
    const forged = await fake((sock) => sock.write(encodeFrame(sealFrame(Buffer.alloc(32, 9), header({ h: H, none: true })))));
    expect(await get(forged.port)).toEqual({ kind: 'failed' });
    const notJson = await fake((sock) => send(sock, Buffer.from('nope')));
    expect(await get(notJson.port)).toEqual({ kind: 'failed' });
    const cut = await fake((sock) => {
      send(sock, header({ h: H, a: sha(gif(500)), size: 500, fmt: 'gif' }));
      sock.end();
    });
    expect(await get(cut.port)).toEqual({ kind: 'failed' });
  });

  it('reports refused, not failed, when the original would go over the budget of our address', async () => {
    const bytes = gif(3 * ANIM_DATA_BYTES);
    const deps: AnimServerDeps = {
      now: Date.now,
      key: () => key,
      selfId: () => OWNER,
      membersAt: () => [FRIEND],
      announced: () => [H],
      original: async () => ({ bytes, fmt: 'gif' }),
      sign: (b) => signBody(owner, b),
    };
    // Room for one request and its original, and a second request, but not a second original.
    const server = new AnimServer(deps, { host: LOOPBACK, port: 0, budgetBytes: 6 * ANIM_DATA_BYTES });
    animServers.push(server);
    expect(await server.start()).toBe(true);
    const port = server.port ?? 0;
    expect((await get(port)).kind).toBe('got');
    expect(await get(port, { req: req({ n: nonce(8) }) })).toEqual({ kind: 'refused' });
  });

  it('reports refused when an owner at capacity closes before sending a byte', async () => {
    let accepted = 0;
    const deps: AnimServerDeps = {
      now: Date.now,
      key: () => key,
      selfId: () => OWNER,
      membersAt: () => (accepted++, [FRIEND]),
      announced: () => [H],
      original: async () => null,
      sign: (b) => signBody(owner, b),
    };
    const server = new AnimServer(deps, { host: LOOPBACK, port: 0, requestMs: 60_000 });
    animServers.push(server);
    expect(await server.start()).toBe(true);
    const port = server.port ?? 0;
    // The two connections one address may hold, accepted and not yet asking.
    const held = [connect({ host: LOOPBACK, port }), connect({ host: LOOPBACK, port })];
    for (const s of held) s.on('error', () => undefined);
    try {
      await until(() => accepted === 2);
      expect(await get(port)).toEqual({ kind: 'refused' });
    } finally {
      for (const s of held) s.destroy();
    }
  });

  it('fails, not refused, when the owner stays silent and closes only after the refusal window', async () => {
    let asked: (sock: Socket) => void = () => undefined;
    const heard = new Promise<Socket>((resolve) => { asked = resolve; });
    const { port } = await fake((sock) => sock.once('data', () => asked(sock)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const pending = get(port);
      const sock = await heard; // connected and asked: the window is running
      await vi.advanceTimersByTimeAsync(REFUSED_WITHIN_MS);
      sock.end();
      expect(await pending).toEqual({ kind: 'failed' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails, not refused, when the owner closes after sending part of a frame', async () => {
    const { port } = await fake((sock) => {
      sock.write(Buffer.from([0, 0]));
      sock.end();
    });
    expect(await get(port)).toEqual({ kind: 'failed' });
  });

  it('reports unreachable without throwing when nothing is listening', async () => {
    const { port } = await fake(() => undefined);
    for (const s of servers.splice(0)) await new Promise((r) => s.close(r));
    expect(await get(port)).toEqual({ kind: 'unreachable' });
  });

  it('reports unreachable once a connect is still pending after the connect timeout', async () => {
    const silent: Socket[] = [];
    const open = (): Socket => {
      const sock = new Socket(); // never connects, as when a firewall drops the handshake
      silent.push(sock);
      return sock;
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let result: FetchResult | null = null;
      void get(0, { open, timeoutMs: undefined }).then((r) => { result = r; });
      await vi.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
      expect(result).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(result).toEqual({ kind: 'unreachable' });
      expect(silent[0].destroyed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails when the owner stalls past the time limit', async () => {
    const bytes = gif(ANIM_DATA_BYTES * 2);
    const { port, socks } = await fake((sock) => {
      send(sock, header({ h: H, a: sha(bytes), size: bytes.length, fmt: 'gif' }));
      send(sock, bytes.subarray(0, ANIM_DATA_BYTES));
    });
    expect(await get(port, { timeoutMs: 150 })).toEqual({ kind: 'failed' });
    await until(() => socks.every((s) => s.destroyed));
  });

  it('fails at once when aborted mid-transfer', async () => {
    const bytes = gif(ANIM_DATA_BYTES * 2);
    const { port, socks } = await fake((sock) => {
      send(sock, header({ h: H, a: sha(bytes), size: bytes.length, fmt: 'gif' }));
      send(sock, bytes.subarray(0, ANIM_DATA_BYTES));
    });
    const ctl = new AbortController();
    const pending = get(port, {}, ctl.signal);
    await until(() => socks.length === 1);
    ctl.abort();
    expect(await pending).toEqual({ kind: 'failed' });
    await until(() => socks.every((s) => s.destroyed));
  });

  it('fails without connecting when already aborted', async () => {
    const { port, socks } = await fake(() => undefined);
    const ctl = new AbortController();
    ctl.abort();
    expect(await get(port, {}, ctl.signal)).toEqual({ kind: 'failed' });
    expect(socks).toHaveLength(0);
  });
});
