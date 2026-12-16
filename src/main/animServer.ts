import { webcrypto } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { ServeGate } from './animServeGate';
import {
  ANIM_DATA_BYTES, encodeFrame, FrameReader, headerSignedBytes, parseAnimRequest, type AnimFmt, type AnimRequest,
  type UnsignedHeader,
} from './animWire';
import { LAN_PORT } from './lanTransport';
import { openFrame, sealFrame } from './roomCrypto';
import { ANIM_MAX_BYTES } from '../shared/emotes';

/** How long a new connection has to send its request. */
export const REQUEST_MS = 10_000;
/** How long a send may wait for the receiver to take bytes. */
export const IDLE_MS = 10_000;
/** The longest one connection lives, from accept. */
export const TOTAL_MS = 60_000;

export interface AnimServerDeps {
  now(): number;
  /** The anim key of the room we are in, or null outside a room. */
  key(): Buffer | null;
  selfId(): string;
  /** Peer ids of the members whose current route is the LAN address `ip`. */
  membersAt(ip: string): string[];
  /** The still hashes our presence offers right now. */
  announced(): readonly string[];
  original(hash: string): Promise<{ bytes: Uint8Array; fmt: AnimFmt } | null>;
  sign(bytes: Uint8Array): string;
}

export interface AnimServerOptions {
  port?: number;
  host?: string;
  requestMs?: number;
  idleMs?: number;
  totalMs?: number;
  /** Bytes per address per window; tests pass a small one. */
  budgetBytes?: number;
}

/** `::ffff:a.b.c.d` (an IPv4 client of a dual-stack socket) as `a.b.c.d`, so it matches the room's LAN addresses. */
export function normaliseIp(address: string | undefined): string | null {
  if (!address) return null;
  return /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address)?.[1] ?? address;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  // WebCrypto hashes on the thread pool, so a 5 MB original doesn't hold up the main process.
  return Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');
}

interface Conn {
  sock: Socket;
  ip: string;
  timers: NodeJS.Timeout[];
  done: boolean;
  /** The request is being answered: its read may still hold up to 5 MB after the socket is gone. */
  busy: boolean;
  /** Frees the slot of an ended connection whose answer hasn't settled. */
  stuck?: NodeJS.Timeout;
  released: boolean;
}

/**
 * Serves our imported emotes' originals to room members on the local network, one original per TCP connection. Every byte
 * from the socket is untrusted until the request has opened with the anim key and passed every check.
 */
export class AnimServer {
  private server: Server | null = null;
  private starting: Promise<boolean> | null = null;
  /** Resolves once every listener this server closed has released the port. */
  private closing: Promise<void> = Promise.resolve();
  /** Bumped by stop(), so a start still in flight knows it was overtaken. */
  private epoch = 0;
  private readonly conns = new Set<Conn>();
  private readonly gate: ServeGate;
  private readonly requestMs: number;
  private readonly idleMs: number;
  private readonly totalMs: number;

  constructor(private readonly deps: AnimServerDeps, private readonly opts: AnimServerOptions = {}) {
    this.gate = new ServeGate(deps.now, opts.budgetBytes);
    this.requestMs = opts.requestMs ?? REQUEST_MS;
    this.idleMs = opts.idleMs ?? IDLE_MS;
    this.totalMs = opts.totalMs ?? TOTAL_MS;
  }

  get listening(): boolean {
    return this.server !== null;
  }

  /** The port we listen on, or null when not listening. */
  get port(): number | null {
    const address = this.server?.address();
    return typeof address === 'object' && address ? address.port : null;
  }

  /** Listens; false (one log line) when the port is taken or anything else stops it. Rooms work either way. */
  start(): Promise<boolean> {
    if (this.server) return Promise.resolve(true);
    if (this.starting) return this.starting;
    const epoch = this.epoch;
    const starting = this.closing.then(() => (epoch === this.epoch ? this.listen(epoch) : false));
    this.starting = starting;
    return starting;
  }

  stop(): void {
    this.epoch++;
    const pending = this.starting ?? Promise.resolve(false);
    this.starting = null;
    const server = this.server;
    this.server = null;
    const closed = server ? new Promise<void>((resolve) => server.close(() => resolve())) : Promise.resolve();
    // Chained: a start right after must not bind while an older listener still holds the port.
    this.closing = Promise.all([this.closing, closed, pending]).then(() => undefined);
    this.finishAll();
  }

  private listen(epoch: number): Promise<boolean> {
    return new Promise((resolve) => {
      const server = createServer({ pauseOnConnect: true, allowHalfOpen: true }, (sock) => this.accept(server, sock));
      const failed = (err: Error): void => {
        console.warn('[anim] not serving originals:', err.message);
        if (epoch === this.epoch) this.starting = null;
        resolve(false);
      };
      server.once('error', failed);
      server.listen(this.opts.port ?? LAN_PORT, this.opts.host ?? '0.0.0.0', () => {
        server.off('error', failed);
        server.on('error', (err) => console.warn('[anim] server error:', err.message));
        if (epoch !== this.epoch) {
          server.close(() => resolve(false));
          return;
        }
        this.server = server;
        this.starting = null;
        resolve(true);
      });
    });
  }

  private accept(server: Server, sock: Socket): void {
    sock.on('error', () => undefined); // 'close' follows and does the bookkeeping
    const ip = normaliseIp(sock.remoteAddress);
    // Checked before a byte is read: only a current member's LAN address, not over budget, gets a slot.
    const welcome = ip !== null && this.deps.membersAt(ip).length > 0 && !this.gate.overBudget(ip);
    if (this.server !== server || !this.deps.key() || !ip || !welcome || !this.gate.open(ip)) {
      sock.destroy();
      return;
    }
    const c: Conn = { sock, ip, timers: [], done: false, busy: false, released: false };
    this.conns.add(c);
    sock.once('close', () => this.finish(c));
    const request = setTimeout(() => this.finish(c), this.requestMs);
    c.timers.push(request, setTimeout(() => this.finish(c), this.totalMs));

    const reader = new FrameReader();
    let asked = false;
    sock.on('data', (chunk: Buffer) => {
      if (asked) return this.finish(c); // one request per connection; anything after it is not ours to read
      let frames: Buffer[];
      try {
        frames = reader.push(chunk);
      } catch {
        return this.finish(c); // FrameTooLarge
      }
      if (!frames.length) return;
      asked = true;
      clearTimeout(request);
      if (frames.length > 1) return this.finish(c);
      c.busy = true;
      void this.answer(c, frames[0]).catch(() => this.finish(c)).finally(() => {
        if (c.stuck) clearTimeout(c.stuck);
        c.busy = false;
        if (c.done) this.release(c);
      });
    });
    sock.on('end', () => {
      if (!asked) this.finish(c); // a client may half-close after its request, not before
    });
    sock.resume();
  }

  /** Ends a connection once, however it ends: timers stop, and its slot is freed once its answer has settled too. */
  private finish(c: Conn): void {
    if (c.done) return;
    c.done = true;
    for (const t of c.timers) clearTimeout(t);
    this.conns.delete(c);
    c.sock.destroy();
    if (!c.busy) this.release(c);
    // A read that never settles mustn't hold the slot for the session; its late result finds the connection done.
    else c.stuck = setTimeout(() => this.release(c), this.totalMs);
  }

  /** Frees a slot only when nothing of the connection is left: a reset mustn't let another read start beside this one. */
  private release(c: Conn): void {
    if (c.released) return;
    c.released = true;
    this.gate.close(c.ip);
  }

  private finishAll(): void {
    for (const c of [...this.conns]) this.finish(c);
  }

  private async answer(c: Conn, frame: Buffer): Promise<void> {
    const key = this.deps.key();
    if (!key) return this.finishAll();
    const req = this.parse(key, frame);
    if (!req || !this.allowed(req, c.ip)) return this.finish(c);
    // Every request costs a frame, so a member who only ever reads headers still runs out of reads and hashes.
    if (!this.gate.spend(c.ip, ANIM_DATA_BYTES)) return this.finish(c);
    const found = await this.deps.original(req.h);
    if (this.endedAfterWait(c, key)) return;
    const orig = found && found.bytes.length > 0 && found.bytes.length <= ANIM_MAX_BYTES ? found : null;
    // The whole original is charged before the header: one that won't fit ends with no byte sent, which the receiver
    // reads as a refusal to retry later, not as a broken transfer that counts toward giving up on the image.
    if (orig && !this.gate.reserve(c.ip, orig.bytes.length)) return this.finish(c);
    const unsigned: UnsignedHeader = orig
      ? { h: req.h, a: await sha256Hex(orig.bytes), size: orig.bytes.length, fmt: orig.fmt }
      : { h: req.h, none: true };
    if (this.endedAfterWait(c, key)) return;
    const header = { ...unsigned, sg: this.deps.sign(headerSignedBytes(unsigned, req)) };
    if (!(await this.send(c, key, Buffer.from(JSON.stringify(header))))) return;
    if (orig) {
      for (let at = 0; at < orig.bytes.length; at += ANIM_DATA_BYTES) {
        const part = orig.bytes.subarray(at, at + ANIM_DATA_BYTES);
        if (this.endedAfterWait(c, key)) return;
        if (!(await this.send(c, key, part))) return;
      }
    }
    // end(), not destroy(): a reset could drop the last frame still on its way. The total timer still frees the slot.
    c.sock.end();
  }

  /** Still in the room whose key opened the request. */
  private sameKey(key: Buffer): boolean {
    const now = this.deps.key();
    return now !== null && now.equals(key);
  }

  /** After an await: ends every connection when we are out of any room, this one when it closed or the room changed. */
  private endedAfterWait(c: Conn, key: Buffer): boolean {
    if (!this.deps.key()) {
      this.finishAll();
      return true;
    }
    if (c.done || !this.sameKey(key)) {
      this.finish(c);
      return true;
    }
    return false;
  }

  private parse(key: Buffer, frame: Buffer): AnimRequest | null {
    const plain = openFrame(key, frame);
    if (!plain) return null;
    try {
      return parseAnimRequest(JSON.parse(plain.toString('utf8')));
    } catch {
      return null;
    }
  }

  /** Re-read now, not at accept: the member may have moved off the LAN or the image off the wheel since. */
  private allowed(req: AnimRequest, ip: string): boolean {
    return req.to === this.deps.selfId() && this.deps.membersAt(ip).includes(req.from)
      && this.deps.announced().includes(req.h) && !this.gate.overBudget(ip);
  }

  /** Writes one sealed frame; resolves once the socket has taken it, false when the connection ended or stalled. */
  private send(c: Conn, key: Buffer, plain: Uint8Array): Promise<boolean> {
    if (c.done) return Promise.resolve(false);
    if (c.sock.write(encodeFrame(sealFrame(key, plain)))) return Promise.resolve(true);
    return new Promise((resolve) => {
      const settle = (ok: boolean): void => {
        clearTimeout(idle);
        c.sock.off('drain', drained);
        c.sock.off('close', closed);
        resolve(ok && !c.done);
      };
      const drained = (): void => settle(true);
      const closed = (): void => settle(false);
      const idle = setTimeout(() => {
        settle(false);
        this.finish(c);
      }, this.idleMs);
      c.sock.once('drain', drained);
      c.sock.once('close', closed);
    });
  }
}
