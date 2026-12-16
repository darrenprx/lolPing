import { FRAME_OVERHEAD, FRAME_PLAIN_MAX } from './roomCrypto';
import { ANIM_MAX_BYTES, HASH_RE } from '../shared/emotes';
import { PEER_RE } from '../shared/roomProtocol';

/** The file bytes one data frame carries. */
export const ANIM_DATA_BYTES = 60 * 1024;

export type AnimFmt = 'gif' | 'webp';

export interface AnimRequest { v: 1; to: string; from: string; h: string; n: string }

export type AnimHeader =
  | { h: string; a: string; size: number; fmt: AnimFmt; sg: string }
  | { h: string; none: true; sg: string };

const NONCE_RE = /^[A-Za-z0-9+/]{22}==$/; // 16 random bytes in base64
const SIG_RE = /^[A-Za-z0-9+/]{86}==$/; // a 64-byte Ed25519 signature in base64
const SHA_RE = /^[0-9a-f]{64}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const matches = (v: unknown, re: RegExp): v is string => typeof v === 'string' && re.test(v);

export function parseAnimRequest(raw: unknown): AnimRequest | null {
  if (!isRecord(raw) || raw.v !== 1) return null;
  const { to, from, h, n } = raw;
  if (!matches(to, PEER_RE) || !matches(from, PEER_RE) || !matches(h, HASH_RE) || !matches(n, NONCE_RE)) return null;
  return { v: 1, to, from, h, n };
}

export function parseAnimHeader(raw: unknown): AnimHeader | null {
  if (!isRecord(raw)) return null;
  const { h, sg } = raw;
  if (!matches(h, HASH_RE) || !matches(sg, SIG_RE)) return null;
  if (raw.none === true) return { h, none: true, sg };
  const { a, size, fmt } = raw;
  if (!matches(a, SHA_RE)) return null;
  if (typeof size !== 'number' || !Number.isInteger(size) || size < 1 || size > ANIM_MAX_BYTES) return null;
  if (fmt !== 'gif' && fmt !== 'webp') return null;
  return { h, a, size, fmt, sg };
}

/** A header without its signature, each side of the union kept apart. */
export type UnsignedHeader = AnimHeader extends infer T ? (T extends AnimHeader ? Omit<T, 'sg'> : never) : never;

/** The bytes the owner signs: bound to the requester and nonce, so an answer can't be replayed to someone else. */
export function headerSignedBytes(h: UnsignedHeader, req: Pick<AnimRequest, 'from' | 'n'>): Uint8Array {
  const body = 'none' in h ? `${h.h}|none` : `${h.h}|${h.a}|${h.size}|${h.fmt}`;
  return new TextEncoder().encode(`lolping-anim-v1|${body}|${req.from}|${req.n}`);
}

/** A sealed packet with its 4-byte big-endian length in front. */
export function encodeFrame(sealed: Uint8Array): Buffer {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(sealed.length);
  return Buffer.concat([head, sealed]);
}

export class FrameTooLarge extends Error {
  constructor() {
    super('frame too large');
    this.name = 'FrameTooLarge';
  }
}

/** Splits a TCP byte stream into sealed frames. */
export class FrameReader {
  private chunks: Buffer[] = [];
  private size = 0;
  /** Bytes the frame in progress needs, prefix included; 0 until its 4-byte length has arrived. */
  private need = 0;

  /** Complete frames so far. Throws FrameTooLarge as soon as a length prefix is over the cap, before its body arrives. */
  push(chunk: Buffer): Buffer[] {
    this.chunks.push(chunk);
    this.size += chunk.length;
    const out: Buffer[] = [];
    // Copy only when the length or the whole declared body is complete, so byte-at-a-time input stays linear.
    for (;;) {
      if (!this.need) {
        if (this.size < 4) break;
        const len = this.join().readUInt32BE(0);
        if (len > FRAME_PLAIN_MAX + FRAME_OVERHEAD) throw new FrameTooLarge();
        this.need = 4 + len;
      }
      if (this.size < this.need) break;
      const all = this.join();
      out.push(Buffer.from(all.subarray(4, this.need)));
      const rest = all.subarray(this.need);
      this.chunks = rest.length ? [rest] : [];
      this.size = rest.length;
      this.need = 0;
    }
    return out;
  }

  private join(): Buffer {
    if (this.chunks.length > 1) this.chunks = [Buffer.concat(this.chunks)];
    return this.chunks[0] ?? Buffer.alloc(0);
  }
}
