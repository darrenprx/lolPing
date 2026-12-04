/** A window's native handle (`getNativeWindowHandle()`: an HWND, 8 bytes on 64-bit Windows) as a number for the helper. */
export function windowHandle(buf: Buffer): number {
  return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
}
