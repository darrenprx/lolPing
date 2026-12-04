import { describe, expect, it } from 'vitest';
import { windowHandle } from '../../src/main/windowHandle';

describe('windowHandle', () => {
  it('reads a 64-bit handle as a number', () => {
    const buf = Buffer.alloc(8);
    buf.writeBigUInt64LE(0x3e0a7en);
    expect(windowHandle(buf)).toBe(0x3e0a7e);
  });

  it('reads a 32-bit handle as a number', () => {
    const buf = Buffer.alloc(4);
    buf.writeUInt32LE(0x10a2c);
    expect(windowHandle(buf)).toBe(0x10a2c);
  });
});
