import { createHash } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AnimServer, normaliseIp, type AnimServerDeps, type AnimServerOptions } from '../../src/main/animServer';
import {
  ANIM_DATA_BYTES, encodeFrame, FrameReader, headerSignedBytes, parseAnimHeader, type AnimFmt, type AnimRequest,
} from '../../src/main/animWire';
import {
  deriveRoomKeys, FRAME_OVERHEAD, FRAME_PLAIN_MAX, makeIdentity, openFrame, peerIdOf, publicKeyOf, sealFrame, signBody,
  verifyBody,
} from '../../src/main/roomCrypto';
import { ANIM_MAX_BYTES } from '../../src/shared/emotes';

const LOOPBACK = '127.0.0.1';
const owner = makeIdentity(Buffer.alloc(32, 1));
const OWNER = peerIdOf(owner.pk);
const FRIEND = '0123456789abcdef';
const OTHER = 'fedcba9876543210';
const H = 'ab'.repeat(16);
const H2 = 'cd'.repeat(16);
const nonce = (n: number): string => Buffer.alloc(16, n).toString('base64');

let key: Buffer;
beforeAll(async () => {
  key = (await deriveRoomKeys('0000000000')).animKey; // scrypt is slow: once per file
});

/** A GIF-looking original of `size` bytes whose content changes along its length. */
const original = (size: number): Uint8Array => {
  const b = Buffer.alloc(size);
  for (let i = 0; i < size; i++) b[i] = (i * 31 + (i >> 8)) & 0xff;
  b.write('GIF89a', 0, 'latin1');
  return b;
};

interface World {
  members: Record<string, string[]>;
  announced: string[];
  originals: Map<string, { bytes: Uint8Array; fmt: AnimFmt }>;
  key: Buffer | null;
  /** Calls to membersAt: one on accept, one more for each request that opens. */
  memberChecks: number;
  reads: number;
  /** While set, original(H) waits for it: a request held mid-answer. */
  hold: Promise<void> | null;
}

const servers: AnimServer[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  vi.restoreAllMocks();
});

function serve(world: World, opts: AnimServerOptions = {}): AnimServer {
  const deps: AnimServerDeps = {
    now: Date.now,
    key: () => world.key,
    selfId: () => OWNER,
    membersAt: (ip) => {
      world.memberChecks++;
      return world.members[ip] ?? [];
    },
    announced: () => world.announced,
    original: async (h) => {
      world.reads++;
      if (world.hold && h === H) await world.hold;
      return world.originals.get(h) ?? null;
    },
    sign: (b) => signBody(owner, b),
  };
  const server = new AnimServer(deps, { host: LOOPBACK, port: 0, ...opts });
  servers.push(server);
  return server;
}

const world = (over: Partial<World> = {}): World => ({
  members: { [LOOPBACK]: [FRIEND] },
  announced: [H, H2],
  originals: new Map(),
  key,
  memberChecks: 0,
  reads: 0,
  hold: null,
  ...over,
});

async function until(cond: () => boolean, ms = 4000): Promise<void> {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** A raw client: every frame it gets is opened with the anim key; `closed` resolves once the server is gone. */
interface Client {
  sock: Socket;
  frames: Buffer[];
  closed: Promise<void>;
  isClosed: () => boolean;
  ask(req: AnimRequest): void;
}

async function client(server: AnimServer): Promise<Client> {
  const port = server.port;
  if (port === null) throw new Error('not listening');
  const sock = connect({ host: LOOPBACK, port });
  const reader = new FrameReader();
  const frames: Buffer[] = [];
  let done = false;
  sock.on('error', () => undefined); // a refusal arrives as a reset
  sock.on('data', (chunk) => {
    for (const f of reader.push(chunk)) {
      const plain = openFrame(key, f);
      if (!plain) throw new Error('a frame that does not open');
      frames.push(plain);
    }
  });
  const closed = new Promise<void>((resolve) => sock.once('close', () => {
    done = true;
    resolve();
  }));
  await new Promise<void>((resolve, reject) => {
    sock.once('connect', () => resolve());
    sock.once('error', reject);
  });
  return {
    sock, frames, closed, isClosed: () => done,
    ask: (req) => sock.write(encodeFrame(sealFrame(key, Buffer.from(JSON.stringify(req))))),
  };
}

const request = (over: Partial<AnimRequest> = {}): AnimRequest =>
  ({ v: 1, to: OWNER, from: FRIEND, h: H, n: nonce(7), ...over });
const ownerKey = (() => {
  const k = publicKeyOf(owner.pk);
  if (!k) throw new Error('bad test key');
  return k;
})();

/** The header in `frame`, checked against the owner's signature for `req`. */
function verifiedHeader(frame: Buffer, req: AnimRequest): ReturnType<typeof parseAnimHeader> {
  const header = parseAnimHeader(JSON.parse(frame.toString('utf8')));
  if (!header) throw new Error('no header');
  const { sg, ...unsigned } = header;
  expect(verifyBody(ownerKey, headerSignedBytes(unsigned, req), sg)).toBe(true);
  return header;
}

describe('normaliseIp', () => {
  it('turns an IPv4-mapped IPv6 address into its IPv4 form and leaves others alone', () => {
    expect(normaliseIp('::ffff:192.168.1.20')).toBe('192.168.1.20');
    expect(normaliseIp('::FFFF:10.0.0.1')).toBe('10.0.0.1');
    expect(normaliseIp('10.0.0.1')).toBe('10.0.0.1');
    expect(normaliseIp('fe80::1')).toBe('fe80::1');
    expect(normaliseIp(undefined)).toBeNull();
  });
});

describe('AnimServer', () => {
  it('closes a connection from an address that is no room member before reading', async () => {
    const w = world({ members: {} });
    const server = serve(w, { requestMs: 60_000 });
    expect(await server.start()).toBe(true);
    const c = await client(server);
    await c.closed; // without sending a byte, long before the request timeout
    expect(c.frames).toEqual([]);
    expect(w.memberChecks).toBe(1);
    expect(w.reads).toBe(0);
  });

  it('serves a signed header and the original in 60 KB frames', async () => {
    const bytes = original(2 * ANIM_DATA_BYTES + 1234);
    const w = world({ originals: new Map([[H, { bytes, fmt: 'gif' }]]) });
    const server = serve(w);
    await server.start();
    const c = await client(server);
    const req = request();
    c.ask(req);
    await c.closed;
    const [head, ...data] = c.frames;
    const header = verifiedHeader(head, req);
    const a = createHash('sha256').update(bytes).digest('hex');
    expect(header).toEqual({ h: H, a, size: bytes.length, fmt: 'gif', sg: expect.any(String) });
    expect(data.map((d) => d.length)).toEqual([ANIM_DATA_BYTES, ANIM_DATA_BYTES, 1234]);
    expect(createHash('sha256').update(Buffer.concat(data)).digest('hex')).toBe(a);
  });

  it('sends no empty frame after an original that is an exact multiple of 60 KB', async () => {
    const bytes = original(2 * ANIM_DATA_BYTES);
    const server = serve(world({ originals: new Map([[H, { bytes, fmt: 'webp' }]]) }));
    await server.start();
    const c = await client(server);
    c.ask(request());
    await c.closed;
    expect(c.frames.slice(1).map((d) => d.length)).toEqual([ANIM_DATA_BYTES, ANIM_DATA_BYTES]);
  });

  it('answers none, signed, for an announced image with no original', async () => {
    const server = serve(world());
    await server.start();
    const c = await client(server);
    const req = request({ h: H2, n: nonce(3) });
    c.ask(req);
    await c.closed;
    expect(c.frames).toHaveLength(1);
    expect(verifiedHeader(c.frames[0], req)).toEqual({ h: H2, none: true, sg: expect.any(String) });
  });

  it('refuses a hash we do not announce, and one removed from the wheel after connecting', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]) });
    const server = serve(w);
    await server.start();
    const first = await client(server);
    first.ask(request({ h: 'ef'.repeat(16) }));
    await first.closed;
    expect(first.frames).toEqual([]);

    const second = await client(server);
    await until(() => w.memberChecks === 3); // two for the first connection, one for this accept
    w.announced = [H2];
    second.ask(request());
    await second.closed;
    expect(second.frames).toEqual([]);
    expect(w.reads).toBe(0);
  });

  it('refuses a member whose route is no longer LAN on their next connection', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]) });
    const server = serve(w, { requestMs: 60_000 });
    await server.start();
    const first = await client(server);
    first.ask(request());
    await first.closed;
    expect(first.frames).toHaveLength(2);

    w.members = {};
    const second = await client(server);
    await second.closed; // on accept, without waiting for a request
    expect(second.frames).toEqual([]);
    expect(w.reads).toBe(1);
  });

  it('refuses a request for someone else, or from someone who is not at that address', async () => {
    const w = world({ members: { [LOOPBACK]: [FRIEND, OTHER] } });
    const server = serve(w);
    await server.start();
    for (const req of [request({ to: OTHER }), request({ from: '1111111111111111' })]) {
      const c = await client(server);
      c.ask(req);
      await c.closed;
      expect(c.frames).toEqual([]);
    }
    w.members = { [LOOPBACK]: [OTHER] };
    const c = await client(server);
    c.ask(request());
    await c.closed;
    expect(c.frames).toEqual([]);
    expect(w.reads).toBe(0);
  });

  it('closes a connection that sends no request in time', async () => {
    const server = serve(world(), { requestMs: 50 });
    await server.start();
    const c = await client(server);
    await c.closed;
    expect(c.frames).toEqual([]);
  });

  it('closes a connection whose first frame is garbage, too large, or not a request', async () => {
    const w = world();
    const server = serve(w);
    await server.start();
    const tooLarge = Buffer.alloc(4);
    tooLarge.writeUInt32BE(FRAME_PLAIN_MAX + FRAME_OVERHEAD + 1);
    const otherKey = Buffer.alloc(32, 5);
    const sends = [
      encodeFrame(Buffer.alloc(100, 3)),
      tooLarge,
      encodeFrame(sealFrame(otherKey, Buffer.from(JSON.stringify(request())))),
      encodeFrame(sealFrame(key, Buffer.from('not json'))),
      encodeFrame(sealFrame(key, Buffer.from(JSON.stringify({ ...request(), v: 2 })))),
    ];
    for (const bytes of sends) {
      const c = await client(server);
      c.sock.write(bytes);
      await c.closed;
      expect(c.frames).toEqual([]);
    }
    expect(w.reads).toBe(0);
  });

  it('closes a connection that sends anything after its request', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]) });
    const server = serve(w);
    await server.start();
    const c = await client(server);
    const req = encodeFrame(sealFrame(key, Buffer.from(JSON.stringify(request()))));
    c.sock.write(Buffer.concat([req, req]));
    await c.closed;
    expect(c.frames).toEqual([]);
  });

  it('sends nothing, not a cut-off original, when the whole original would go over the address budget', async () => {
    const bytes = original(3 * ANIM_DATA_BYTES);
    const w = world({ members: { [LOOPBACK]: [FRIEND, OTHER] }, originals: new Map([[H, { bytes, fmt: 'gif' }]]) });
    // The first request and its original take 4 frames of 6; a second member at the same address would need 4 more.
    const server = serve(w, { budgetBytes: 6 * ANIM_DATA_BYTES });
    await server.start();
    const first = await client(server);
    first.ask(request());
    await first.closed;
    expect(first.frames.slice(1).map((d) => d.length)).toEqual([ANIM_DATA_BYTES, ANIM_DATA_BYTES, ANIM_DATA_BYTES]);

    const second = await client(server);
    second.ask(request({ from: OTHER, n: nonce(60) }));
    await second.closed;
    expect(second.frames).toEqual([]); // no header: the receiver reads it as a refusal, not a failed fetch
  });

  it('charges each request, so a member who only reads headers runs out', async () => {
    const w = world();
    const server = serve(w, { budgetBytes: 3 * ANIM_DATA_BYTES });
    await server.start();
    const got: number[] = [];
    for (let n = 0; n < 4; n++) {
      const c = await client(server);
      c.ask(request({ h: H2, n: nonce(40 + n) }));
      await c.closed;
      got.push(c.frames.length);
    }
    expect(got).toEqual([1, 1, 1, 0]);
    expect(w.reads).toBe(3);
  });

  it('refuses a connection from an address over budget, even when it comes back under a new member id', async () => {
    const w = world();
    const server = serve(w, { budgetBytes: ANIM_DATA_BYTES, requestMs: 60_000 });
    await server.start();
    const first = await client(server);
    first.ask(request({ h: H2 }));
    await first.closed;
    expect(first.frames).toHaveLength(1);
    const refused = await client(server);
    await refused.closed; // on accept, without a request
    expect(refused.frames).toEqual([]);
    w.members[LOOPBACK] = [OTHER]; // left and joined again with a new id
    const again = await client(server);
    again.ask(request({ from: OTHER, h: H2, n: nonce(50) }));
    await again.closed;
    expect(again.frames).toEqual([]);
  });

  it('frees the slots of reads that never finish', async () => {
    const w = world({
      originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]),
      hold: new Promise<void>(() => undefined),
    });
    const server = serve(w, { totalMs: 100, requestMs: 60_000 });
    await server.start();
    const held = [await client(server), await client(server)];
    held.forEach((c, i) => c.ask(request({ n: nonce(80 + i) })));
    await until(() => w.reads === 2);
    await Promise.all(held.map((c) => c.closed));
    // Refused while the reads hold the slots, served once they are given up on.
    let served: Client | null = null;
    for (let n = 0; !served; n++) {
      const c = await client(server);
      c.ask(request({ h: H2, n: nonce(90 + n) }));
      await c.closed;
      if (c.frames.length) served = c;
    }
    expect(served.frames).toHaveLength(1);
    expect(held.map((c) => c.frames)).toEqual([[], []]);
  });

  it('closes a connection at the total timeout, and keeps its slot until its read is done', async () => {
    let release = (): void => undefined;
    const w = world({
      originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]),
      hold: new Promise<void>((r) => { release = r; }),
    });
    const server = serve(w, { totalMs: 100, requestMs: 60_000 });
    await server.start();
    const held = [await client(server), await client(server)];
    held.forEach((c, i) => c.ask(request({ n: nonce(60 + i) })));
    await until(() => w.reads === 2);
    await Promise.all(held.map((c) => c.closed));
    expect(held.map((c) => c.frames)).toEqual([[], []]);
    // Both reads are still in flight: a third connection from this address is refused, its request never read.
    const third = await client(server);
    third.ask(request({ n: nonce(62) }));
    await third.closed;
    expect(third.frames).toEqual([]);
    expect(w.reads).toBe(2);
    w.hold = null;
    release();
    let served: Client | null = null;
    for (let n = 0; !served; n++) {
      const c = await client(server);
      c.ask(request({ h: H2, n: nonce(70 + n) }));
      await c.closed;
      if (c.frames.length) served = c;
    }
    expect(served.frames).toHaveLength(1);
  });

  it('closes every connection, and answers nothing, once we have left the room', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]) });
    const server = serve(w, { requestMs: 60_000 });
    await server.start();
    const idle = await client(server);
    const asking = await client(server);
    await until(() => w.memberChecks === 2);
    w.key = null;
    asking.ask(request());
    await Promise.all([idle.closed, asking.closed]);
    expect([idle.frames, asking.frames]).toEqual([[], []]);
    expect(w.reads).toBe(0);
  });

  it('answers nothing when we leave the room while the original is being read', async () => {
    let release = (): void => undefined;
    const w = world({
      originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]),
      hold: new Promise<void>((r) => { release = r; }),
    });
    const server = serve(w);
    await server.start();
    const c = await client(server);
    c.ask(request());
    await until(() => w.reads === 1);
    w.key = null;
    release();
    await c.closed;
    expect(c.frames).toEqual([]);
  });

  it('closes a connection that sends a second request while the first is being answered', async () => {
    let release = (): void => undefined;
    const w = world({
      originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]),
      hold: new Promise<void>((r) => { release = r; }),
    });
    const server = serve(w);
    await server.start();
    const c = await client(server);
    c.ask(request());
    await until(() => w.reads === 1);
    c.ask(request({ n: nonce(30) }));
    await c.closed;
    release();
    expect(c.frames).toEqual([]);
    expect(w.reads).toBe(1);
  });

  it('closes open connections on stop(), and serves again after start()', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]) });
    const server = serve(w);
    await server.start();
    const a = await client(server);
    const b = await client(server);
    await until(() => w.memberChecks === 2);
    server.stop();
    expect(server.listening).toBe(false);
    await Promise.all([a.closed, b.closed]);
    expect(await server.start()).toBe(true);
    // Both slots of this address were freed: two more connections are served.
    const [c, d] = [await client(server), await client(server)];
    c.ask(request());
    d.ask(request({ n: nonce(8) }));
    await Promise.all([c.closed, d.closed]);
    expect([c.frames.length, d.frames.length]).toEqual([2, 2]);
  });

  it('closes a connection whose receiver stops reading, and frees its slot', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(ANIM_MAX_BYTES), fmt: 'gif' }]]) });
    const server = serve(w, { idleMs: 100, totalMs: 60_000 });
    await server.start();
    const stalled = [await client(server), await client(server)];
    stalled.forEach((c, i) => {
      c.sock.pause();
      c.ask(request({ n: nonce(20 + i) }));
    });
    // A third connection from this address is refused until the server has given up on a stalled one.
    let served: Client | null = null;
    for (let n = 0; !served; n++) {
      const c = await client(server);
      c.ask(request({ h: H2, n: nonce(n) }));
      await c.closed;
      if (c.frames.length) served = c;
      else await new Promise((r) => setTimeout(r, 20));
    }
    expect(served.frames).toHaveLength(1);
  }, 10_000);

  it('frees a slot however a connection ends', async () => {
    const w = world({ originals: new Map([[H, { bytes: original(5000), fmt: 'gif' }]]) });
    const server = serve(w, { requestMs: 50 });
    await server.start();
    const timedOut = await client(server);
    const garbage = await client(server);
    garbage.sock.write(encodeFrame(Buffer.alloc(50, 1)));
    await Promise.all([timedOut.closed, garbage.closed]);
    const gone = await client(server);
    await until(() => w.memberChecks === 3);
    gone.sock.destroy();
    await gone.closed;
    const served = await client(server);
    const also = await client(server);
    served.ask(request());
    also.ask(request({ n: nonce(9) }));
    await Promise.all([served.closed, also.closed]);
    expect([served.frames.length, also.frames.length]).toEqual([2, 2]);
  });

  it('refuses a third connection from one address while two are open', async () => {
    const w = world();
    const server = serve(w);
    await server.start();
    const a = await client(server);
    const b = await client(server);
    const c = await client(server);
    await c.closed;
    expect(a.isClosed() || b.isClosed()).toBe(false);
  });

  it('resolves start() true without a second listener when already listening', async () => {
    const server = serve(world());
    expect(await server.start()).toBe(true);
    const port = server.port;
    expect(await Promise.all([server.start(), server.start()])).toEqual([true, true]);
    expect(server.port).toBe(port);
  });

  it('resolves start() false when the port is taken', async () => {
    const first = serve(world());
    await first.start();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const second = serve(world(), { port: first.port ?? undefined });
    expect(await second.start()).toBe(false);
    expect(second.listening).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('resolves a start() that stop() overtakes false, and can start again', async () => {
    const server = serve(world());
    const pending = server.start();
    server.stop();
    expect(await pending).toBe(false);
    expect(await server.start()).toBe(true);
  });
});
