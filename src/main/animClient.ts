import { webcrypto, type KeyObject } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import {
  ANIM_DATA_BYTES, encodeFrame, FrameReader, headerSignedBytes, parseAnimHeader, type AnimFmt, type AnimHeader,
  type AnimRequest,
} from './animWire';
import { checkAnim } from './emoteLibrary';
import { openFrame, sealFrame, verifyBody } from './roomCrypto';
import { sniffImage } from '../shared/imageSniff';

export type FetchResult =
  | { kind: 'none' }
  | { kind: 'have'; a: string }
  | { kind: 'got'; a: string; fmt: AnimFmt; bytes: Uint8Array }
  /** No connection was made: the connect timed out or was refused. */
  | { kind: 'unreachable' }
  /** Connected, but the owner closed at once without a byte: it was busy, or our share of its budget is spent. */
  | { kind: 'refused' }
  | { kind: 'failed' };

export interface FetchOptions {
  host: string;
  port: number;
  /** The room's anim key: every frame in both directions is sealed with it. */
  key: Buffer;
  req: AnimRequest;
  /** The member's public key: the header must be signed by it, for this request. */
  owner: KeyObject;
  /** True when the cache already holds the original `a`, so its bytes are not needed. */
  have(a: string): boolean;
  signal: AbortSignal;
  /** The whole fetch, connect to last byte. Default 60 s. */
  timeoutMs?: number;
  /** The connect alone. Default CONNECT_TIMEOUT_MS. */
  connectTimeoutMs?: number;
  /** After the connect, how long a close with no byte still counts as refused. Default REFUSED_WITHIN_MS. */
  refusedWithinMs?: number;
  /** Opens the socket; tests pass one that never connects. */
  open?: (to: { host: string; port: number }) => Socket;
}

export const FETCH_TIMEOUT_MS = 60_000;
/** A LAN connect takes milliseconds: one still pending after this is dropped, e.g. by a firewall that only lets UDP in. */
export const CONNECT_TIMEOUT_MS = 5_000;
/** An owner refuses at once; a silent connection closed later is a failure, so it can't hold a slot for free. */
export const REFUSED_WITHIN_MS = 2_000;

/**
 * Fetches one original from a room member over one connection and verifies it. The owner may be hostile, so nothing is
 * allocated before its signature checks out, nothing past the signed size is kept, and nothing reaches the disk here.
 * Never rejects: every failure, timeout and abort is `failed`.
 */
export function fetchOriginal(o: FetchOptions): Promise<FetchResult> {
  return new Promise((resolve) => {
    if (o.signal.aborted) return resolve({ kind: 'failed' });
    const sock = (o.open ?? connect)({ host: o.host, port: o.port });
    const reader = new FrameReader();
    let settled = false;
    let connected = false;
    let received = false;
    let refusable = false;
    let refuseTimer: NodeJS.Timeout | undefined;
    let header: Extract<AnimHeader, { size: number }> | null = null;
    let buf: Buffer | null = null;
    let got = 0;
    let frames = 0;
    let expectedFrames = 0;
    /** Every signed byte is in: the owner closing now is normal, only the checks remain. */
    let complete = false;

    const settle = (result: FetchResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(connectTimer);
      clearTimeout(refuseTimer);
      o.signal.removeEventListener('abort', onAbort);
      sock.destroy(); // frees the server's slot at once
      resolve(result);
    };
    const fail = (): void => settle({ kind: 'failed' });
    const onAbort = (): void => fail();
    const unreachable = (): void => settle({ kind: 'unreachable' });
    const timer = setTimeout(fail, o.timeoutMs ?? FETCH_TIMEOUT_MS);
    const connectTimer = setTimeout(unreachable, o.connectTimeoutMs ?? CONNECT_TIMEOUT_MS);
    o.signal.addEventListener('abort', onAbort, { once: true });

    const verifyAll = async (h: Extract<AnimHeader, { size: number }>, bytes: Buffer): Promise<void> => {
      const digest = Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');
      if (digest !== h.a || checkAnim(bytes) !== null || sniffImage(bytes) !== h.fmt) return fail();
      settle({ kind: 'got', a: h.a, fmt: h.fmt, bytes });
    };

    /** The first frame: the owner's signed header. Returns false when the fetch ended. */
    const onHeader = (plain: Buffer): boolean => {
      let parsed: AnimHeader | null;
      try {
        parsed = parseAnimHeader(JSON.parse(plain.toString('utf8')));
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.h !== o.req.h) return fail(), false;
      const { sg, ...unsigned } = parsed;
      if (!verifyBody(o.owner, headerSignedBytes(unsigned, o.req), sg)) return fail(), false;
      if ('none' in parsed) return settle({ kind: 'none' }), false;
      if (o.have(parsed.a)) return settle({ kind: 'have', a: parsed.a }), false;
      header = parsed;
      buf = Buffer.alloc(parsed.size); // sized only now: the signature vouches for it, and it is at most 5 MB
      expectedFrames = Math.ceil(parsed.size / ANIM_DATA_BYTES);
      return true;
    };

    const onData = (chunk: Buffer): void => {
      received = true;
      let opened: Buffer[];
      try {
        opened = reader.push(chunk);
      } catch {
        return fail(); // FrameTooLarge
      }
      for (const frame of opened) {
        if (settled) return;
        const plain = openFrame(o.key, frame);
        if (!plain) return fail();
        if (!header || !buf) {
          if (!onHeader(plain)) return;
          continue;
        }
        frames++;
        // A frame past the signed size, or past the frames that size needs, is the owner lying: stop reading.
        if (got >= header.size || frames > expectedFrames || plain.length === 0 || got + plain.length > header.size) {
          return fail();
        }
        plain.copy(buf, got);
        got += plain.length;
      }
      if (header && buf && got === header.size) {
        complete = true;
        sock.pause();
        sock.removeListener('data', onData);
        void verifyAll(header, buf).catch(fail);
      }
    };

    // A no-op once settled; an error before the connect means nothing was reached at all.
    const lost = (): void => {
      if (complete) return;
      if (!connected) unreachable();
      else if (!received && refusable) settle({ kind: 'refused' });
      else fail();
    };
    sock.on('error', lost);
    sock.on('close', lost);
    sock.on('data', onData);
    sock.once('connect', () => {
      connected = true;
      clearTimeout(connectTimer);
      refusable = true;
      refuseTimer = setTimeout(() => { refusable = false; }, o.refusedWithinMs ?? REFUSED_WITHIN_MS);
      sock.write(encodeFrame(sealFrame(o.key, Buffer.from(JSON.stringify(o.req)))));
    });
  });
}
