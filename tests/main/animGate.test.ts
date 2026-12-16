import { afterEach, describe, expect, it, vi } from 'vitest';
import { animOn, originalResolver, ServeSwitch, shouldServe } from '../../src/main/animGate';
import { AnimServer } from '../../src/main/animServer';

const ON = { enabled: true, friendEmotes: true, emotesFeature: true };

describe('animOn', () => {
  it('is on only when not paused, with friends\' custom emotes and the emotes feature on', () => {
    expect(animOn(ON)).toBe(true);
    expect(animOn({ ...ON, enabled: false })).toBe(false);
    expect(animOn({ ...ON, friendEmotes: false })).toBe(false);
    expect(animOn({ ...ON, emotesFeature: false })).toBe(false);
  });
});

describe('shouldServe', () => {
  it('serves only in an active room while originals move', () => {
    expect(shouldServe({ inRoom: true, animOn: animOn(ON) })).toBe(true);
    expect(shouldServe({ inRoom: false, animOn: animOn(ON) })).toBe(false);
  });

  it('serves nothing while paused, even in a room', () => {
    expect(shouldServe({ inRoom: true, animOn: animOn({ ...ON, enabled: false }) })).toBe(false);
  });
});

describe('originalResolver', () => {
  const bound = (peer: string, hash: string): string | null => (peer === 'p1' && hash === 'h1' ? 'lolping://emotes/a.anim' : null);

  it('gives the sender\'s bound original while originals move', () => {
    expect(originalResolver(() => animOn(ON), bound)('p1', 'h1')).toBe('lolping://emotes/a.anim');
    expect(originalResolver(() => animOn(ON), bound)('p2', 'h1')).toBeNull();
  });

  it('gives nothing for our own placements', () => {
    expect(originalResolver(() => animOn(ON), bound)(null, 'h1')).toBeNull();
  });

  it('gives nothing with friends\' custom emotes off, paused, or the emotes feature off', () => {
    for (const off of [{ friendEmotes: false }, { enabled: false }, { emotesFeature: false }]) {
      expect(originalResolver(() => animOn({ ...ON, ...off }), bound)('p1', 'h1')).toBeNull();
    }
  });
});

describe('ServeSwitch', () => {
  const servers: AnimServer[] = [];
  const server = (): AnimServer => {
    const s = new AnimServer({
      now: Date.now, key: () => null, selfId: () => 'self', membersAt: () => [], announced: () => [],
      original: async () => null, sign: () => '',
    }, { port: 0, host: '127.0.0.1' });
    servers.push(s);
    return s;
  };
  afterEach(() => {
    for (const s of servers.splice(0)) s.stop();
  });

  it('listens while wanted and closes when not', async () => {
    const s = server();
    const changed = vi.fn();
    const sw = new ServeSwitch(s, changed);
    sw.set(true);
    await vi.waitFor(() => expect(s.listening).toBe(true));
    expect(changed).toHaveBeenCalledTimes(1);
    sw.set(false);
    expect(s.listening).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('never listens when turned off before its start settles', async () => {
    const s = server();
    const starts: Promise<boolean>[] = [];
    const start = (): Promise<boolean> => {
      const p = s.start();
      starts.push(p);
      return p;
    };
    const sw = new ServeSwitch({ start, stop: () => s.stop() }, () => undefined);
    sw.set(true);
    sw.set(false);
    expect(await starts[0]).toBe(false);
    expect(s.listening).toBe(false);
  });

  it('starts once per change, not on every repeat', async () => {
    const s = server();
    let starts = 0;
    const sw = new ServeSwitch({ start: () => (starts++, s.start()), stop: () => s.stop() }, () => undefined);
    sw.set(true);
    sw.set(true);
    sw.set(true);
    await vi.waitFor(() => expect(s.listening).toBe(true));
    expect(starts).toBe(1);
  });

  it('listens afresh on resume only while wanted', async () => {
    const s = server();
    let starts = 0;
    const sw = new ServeSwitch({ start: () => (starts++, s.start()), stop: () => s.stop() }, () => undefined);
    sw.resume();
    expect(starts).toBe(0);
    sw.set(true);
    await vi.waitFor(() => expect(s.listening).toBe(true));
    sw.resume();
    expect(s.listening).toBe(false); // the old listener is closed at once
    await vi.waitFor(() => expect(s.listening).toBe(true));
    expect(starts).toBe(2);
    sw.set(false);
    sw.resume(); // as after waking up while paused
    expect(starts).toBe(2);
    expect(s.listening).toBe(false);
  });
});
