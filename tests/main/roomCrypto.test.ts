import { describe, expect, it } from 'vitest';
import {
  deriveRoomKeys, FRAME_PLAIN_MAX, makeIdentity, MAX_PACKET, open, openFrame, peerIdOf, publicKeyOf, seal, sealFrame,
  signBody, verifyBody,
} from '../../src/main/roomCrypto';
import { PEER_RE } from '../../src/shared/roomProtocol';

describe('deriveRoomKeys', () => {
  // Computed once with plain node:crypto (scrypt N=2^15 r=8 p=1, then HKDF-SHA256). Every OS must derive the same keys.
  it('matches the known-answer vectors', async () => {
    const k = await deriveRoomKeys('0000000000');
    expect(k.msgKey.toString('hex')).toBe('2b8ef59047332409e1662fe75774f9383fcd16b655fcb3db975f0e80ad2043da');
    expect(k.relayTopic).toBe('0381782f350540d4639958bed594ae3b2b1a3d11683146e542edb34db89b6910');
    expect(k.animKey.toString('hex')).toBe('9aefaacbf7fcaf49366fac86219f86de0f0d65ce20063d156466d810516bc9cb');
    expect(Object.keys(k).sort()).toEqual(['animKey', 'msgKey', 'relayTopic']);
  });

  it('derives an anim key different from the message key', async () => {
    const k = await deriveRoomKeys('0000000000');
    expect(k.animKey).toHaveLength(32);
    expect(k.animKey.equals(k.msgKey)).toBe(false);
  });

  it('gives different codes different keys', async () => {
    const [a, b] = await Promise.all([deriveRoomKeys('0000000000'), deriveRoomKeys('0000000011')]);
    expect(a.msgKey.equals(b.msgKey)).toBe(false);
  });
});

describe('seal / open', () => {
  const key = Buffer.alloc(32, 7);
  const msg = new TextEncoder().encode('{"t":"bye"}');

  it('round-trips', () => {
    expect(open(key, seal(key, msg))).toEqual(Buffer.from(msg));
  });

  it('uses a fresh nonce every time', () => {
    expect(seal(key, msg).equals(seal(key, msg))).toBe(false);
  });

  it('rejects any flipped byte', () => {
    const packet = seal(key, msg);
    for (let i = 0; i < packet.length; i++) {
      const bad = Buffer.from(packet);
      bad[i] ^= 1;
      expect(open(key, bad)).toBeNull();
    }
  });

  it('rejects a wrong key, a truncated packet and an oversize packet', () => {
    const packet = seal(key, msg);
    expect(open(Buffer.alloc(32, 8), packet)).toBeNull();
    expect(open(key, packet.subarray(0, 20))).toBeNull();
    expect(open(key, new Uint8Array(0))).toBeNull();
    expect(open(key, Buffer.concat([packet, Buffer.alloc(MAX_PACKET)]))).toBeNull();
  });

  it('refuses to seal more than fits in a packet', () => {
    expect(() => seal(key, new Uint8Array(MAX_PACKET))).toThrow();
  });
});

describe('sealFrame / openFrame', () => {
  const key = Buffer.alloc(32, 7);

  it('round-trips a 64 KB frame and refuses 64 KB + 1', () => {
    const plain = Buffer.alloc(FRAME_PLAIN_MAX, 5);
    expect(openFrame(key, sealFrame(key, plain))).toEqual(plain);
    expect(() => sealFrame(key, new Uint8Array(FRAME_PLAIN_MAX + 1))).toThrow();
  });

  it('opens no frame sealed with the message key, and no room packet with the anim key', () => {
    const msgKey = Buffer.alloc(32, 1);
    const animKey = Buffer.alloc(32, 2);
    const plain = new TextEncoder().encode('hello');
    expect(openFrame(animKey, sealFrame(msgKey, plain))).toBeNull();
    expect(openFrame(animKey, seal(animKey, plain))).toBeNull();
    expect(open(animKey, sealFrame(animKey, plain))).toBeNull();
    expect(openFrame(animKey, sealFrame(animKey, plain))).toEqual(Buffer.from(plain));
  });

  it('rejects any flipped byte and truncated frames', () => {
    const frame = sealFrame(key, new TextEncoder().encode('hi'));
    for (let i = 0; i < frame.length; i++) {
      const bad = Buffer.from(frame);
      bad[i] ^= 1;
      expect(openFrame(key, bad)).toBeNull();
    }
    expect(openFrame(key, frame.subarray(0, 20))).toBeNull();
  });
});

describe('room signatures', () => {
  const seed = (v: number): Uint8Array => new Uint8Array(32).fill(v);
  const body = new TextEncoder().encode('{"t":"bye"}');

  it('derives the same key and peer id from the same seed', () => {
    const a = makeIdentity(seed(1));
    expect(a.pk).toHaveLength(32);
    expect(makeIdentity(seed(1)).pk.equals(a.pk)).toBe(true);
    expect(peerIdOf(a.pk)).toMatch(PEER_RE);
    expect(peerIdOf(makeIdentity(seed(1)).pk)).toBe(peerIdOf(a.pk));
    expect(peerIdOf(makeIdentity(seed(2)).pk)).not.toBe(peerIdOf(a.pk));
  });

  it('verifies a signature only for the same bytes and the same key', () => {
    const a = makeIdentity(seed(1));
    const sig = signBody(a, body);
    expect(sig).toHaveLength(88);
    const key = publicKeyOf(a.pk);
    expect(key).not.toBeNull();
    if (!key) return;
    expect(verifyBody(key, body, sig)).toBe(true);
    const changed = Uint8Array.from(body);
    changed[3] ^= 1;
    expect(verifyBody(key, changed, sig)).toBe(false);
    expect(verifyBody(key, body, signBody(makeIdentity(seed(2)), body))).toBe(false);
  });

  it('rejects malformed signatures and keys without throwing', () => {
    const a = makeIdentity(seed(1));
    const key = publicKeyOf(a.pk);
    if (!key) throw new Error('no key');
    expect(verifyBody(key, body, Buffer.alloc(63).toString('base64'))).toBe(false);
    expect(verifyBody(key, body, '!!!')).toBe(false);
    expect(publicKeyOf(Buffer.alloc(31))).toBeNull();
  });
});
