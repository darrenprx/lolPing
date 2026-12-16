import { describe, expect, it } from 'vitest';
import {
  ANIM_DATA_BYTES, encodeFrame, FrameReader, FrameTooLarge, headerSignedBytes, parseAnimHeader, parseAnimRequest,
} from '../../src/main/animWire';
import { FRAME_OVERHEAD, FRAME_PLAIN_MAX } from '../../src/main/roomCrypto';
import { ANIM_MAX_BYTES } from '../../src/shared/emotes';

const H = 'ab'.repeat(16);
const A = 'cd'.repeat(32);
const F = '0123456789abcdef';
const N = Buffer.alloc(16, 9).toString('base64');
const SG = Buffer.alloc(64, 1).toString('base64');

describe('FrameReader', () => {
  const frames = [Buffer.from('one'), Buffer.alloc(300, 2), Buffer.from('three')];
  const wire = Buffer.concat(frames.map((f) => encodeFrame(f)));

  it('reads frames split across any chunk boundary', () => {
    const byByte = new FrameReader();
    const got: Buffer[] = [];
    for (const b of wire) got.push(...byByte.push(Buffer.from([b])));
    expect(got).toEqual(frames);
    expect(new FrameReader().push(wire)).toEqual(frames);
  });

  it('yields a max-size frame fed one byte at a time', () => {
    const body = Buffer.alloc(FRAME_PLAIN_MAX + FRAME_OVERHEAD, 7);
    const reader = new FrameReader();
    const got: Buffer[] = [];
    for (const b of encodeFrame(body)) got.push(...reader.push(Buffer.from([b])));
    expect(got).toEqual([body]);
  });

  it('throws FrameTooLarge for a declared length over the cap before buffering it', () => {
    const reader = new FrameReader();
    const head = Buffer.alloc(4);
    head.writeUInt32BE(FRAME_PLAIN_MAX + FRAME_OVERHEAD + 1);
    expect(() => reader.push(head)).toThrow(FrameTooLarge);
    const ok = Buffer.alloc(4);
    ok.writeUInt32BE(FRAME_PLAIN_MAX + FRAME_OVERHEAD);
    expect(new FrameReader().push(ok)).toEqual([]);
  });

  it('keeps the data chunk size inside one frame', () => {
    expect(ANIM_DATA_BYTES).toBe(60 * 1024);
    expect(ANIM_DATA_BYTES).toBeLessThan(FRAME_PLAIN_MAX);
  });
});

describe('headerSignedBytes', () => {
  it('signs the exact header string', () => {
    expect(new TextDecoder().decode(headerSignedBytes({ h: H, a: A, size: 10, fmt: 'gif' }, { from: F, n: N })))
      .toBe(`lolping-anim-v1|${H}|${A}|10|gif|${F}|${N}`);
  });

  it('signs the none answer without the file fields', () => {
    expect(new TextDecoder().decode(headerSignedBytes({ h: H, none: true }, { from: F, n: N })))
      .toBe(`lolping-anim-v1|${H}|none|${F}|${N}`);
  });
});

describe('parseAnimRequest', () => {
  const good = { v: 1, to: F, from: 'fedcba9876543210', h: H, n: N };

  it('accepts a well-formed request', () => {
    expect(parseAnimRequest(good)).toEqual(good);
  });

  it('rejects requests with bad version, ids, hashes or nonces', () => {
    const bad: unknown[] = [
      null, 'x', [], {}, { ...good, v: 2 }, { ...good, to: 'ABCDEF0123456789' }, { ...good, to: 'abc' },
      { ...good, from: 5 }, { ...good, h: 'ab'.repeat(15) }, { ...good, h: 'AB'.repeat(16) },
      { ...good, n: 'x'.repeat(24) }, { ...good, n: N.slice(1) }, { ...good, n: `${N}=` }, { ...good, n: undefined },
    ];
    for (const b of bad) expect(parseAnimRequest(b)).toBeNull();
  });
});

describe('parseAnimHeader', () => {
  const file = { h: H, a: A, size: 10, fmt: 'webp', sg: SG };

  it('accepts a file header and a none header', () => {
    expect(parseAnimHeader(file)).toEqual(file);
    expect(parseAnimHeader({ h: H, none: true, sg: SG })).toEqual({ h: H, none: true, sg: SG });
    expect(parseAnimHeader({ ...file, size: ANIM_MAX_BYTES })).not.toBeNull();
  });

  it('rejects headers with bad hashes, sizes, formats or signatures', () => {
    const bad: unknown[] = [
      null, 3, [], {}, { ...file, h: 'zz' }, { ...file, a: 'CD'.repeat(32) }, { ...file, a: 'cd'.repeat(31) },
      { ...file, size: 0 }, { ...file, size: ANIM_MAX_BYTES + 1 }, { ...file, size: 1.5 }, { ...file, size: '10' },
      { ...file, size: -1 }, { ...file, fmt: 'png' }, { ...file, fmt: undefined }, { ...file, sg: SG.slice(1) },
      { ...file, sg: '!'.repeat(88) }, { ...file, sg: undefined },
      { h: H, none: false, sg: SG }, { h: H, none: true, sg: 'short' }, { h: 'bad', none: true, sg: SG },
    ];
    for (const b of bad) expect(parseAnimHeader(b)).toBeNull();
  });

  it('returns only the known fields', () => {
    expect(parseAnimHeader({ h: H, none: true, sg: SG, extra: 1 })).toEqual({ h: H, none: true, sg: SG });
    expect(parseAnimHeader({ ...file, extra: 1 })).toEqual(file);
  });
});
