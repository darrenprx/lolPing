import { afterEach, describe, expect, it, vi } from 'vitest';
import { animOn, isAnnounced, originalResolver, planAnimSync, ServeSwitch, shouldServe } from '../../src/main/animGate';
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
  const room = { inRoom: true, roomsFeature: true, animOn: true };

  it('serves only in an active room while originals move', () => {
    expect(shouldServe(room)).toBe(true);
    expect(shouldServe({ ...room, inRoom: false })).toBe(false);
  });

  it('serves nothing while paused or with rooms off, even in a room', () => {
    expect(shouldServe({ ...room, animOn: animOn({ ...ON, enabled: false }) })).toBe(false);
    expect(shouldServe({ ...room, roomsFeature: false })).toBe(false);
  });
});

describe('isAnnounced', () => {
  const peers = [{ peer: 'p1', em: ['h1', 'h2'] }, { peer: 'p2', em: ['h3'] }];

  it('accepts a hash the member announced', () => {
    expect(isAnnounced(peers, 'p1', 'h2')).toBe(true);
  });

  it('rejects a hash the member never announced, even if another member did', () => {
    expect(isAnnounced(peers, 'p1', 'h3')).toBe(false);
    expect(isAnnounced(peers, 'p1', 'random')).toBe(false);
  });

  it('rejects a member the room does not list as serving', () => {
    expect(isAnnounced(peers, 'p9', 'h1')).toBe(false);
    expect(isAnnounced([], 'p1', 'h1')).toBe(false);
  });
});

describe('planAnimSync', () => {
  const idle = { room: null, on: false };
  const inRoom = { room: 'ABC', phase: 'active', on: true, roomsFeature: true };

  it('leaves, warms and serves when a room is joined with originals on', () => {
    expect(planAnimSync(idle, inRoom)).toEqual({
      next: { room: 'ABC', on: true }, leave: true, warm: true, tick: true, serve: true,
    });
  });

  it('leaves without warming when the room is gone', () => {
    const plan = planAnimSync({ room: 'ABC', on: true }, { ...inRoom, room: null, phase: 'idle' });
    expect(plan).toMatchObject({ leave: true, warm: false, tick: false, serve: false });
  });

  it('leaves again when another room replaces the old one', () => {
    const plan = planAnimSync({ room: 'ABC', on: true }, { ...inRoom, room: 'XYZ' });
    expect(plan).toMatchObject({ leave: true, warm: true });
  });

  it('does nothing for a repeat of the same state', () => {
    expect(planAnimSync({ room: 'ABC', on: true }, inRoom)).toEqual({
      next: { room: 'ABC', on: true }, leave: false, warm: false, tick: false, serve: true,
    });
  });

  it('ticks and stops serving when a pause switches originals off', () => {
    expect(planAnimSync({ room: 'ABC', on: true }, { ...inRoom, on: false })).toMatchObject({
      leave: false, tick: true, serve: false,
    });
  });

  it('does not serve while the room is still connecting or rooms are off', () => {
    expect(planAnimSync(idle, { ...inRoom, phase: 'connecting' }).serve).toBe(false);
    expect(planAnimSync(idle, { ...inRoom, roomsFeature: false }).serve).toBe(false);
  });
});

describe('originalResolver', () => {
  const bound = (peer: string, hash: string): string | null => (
    peer === 'p1' && hash === 'h1' ? 'lolping://emotes/a.anim' : null
  );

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

  it('logs rather than rejects when the change callback throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const sw = new ServeSwitch({ start: () => Promise.resolve(true), stop: () => undefined }, () => {
      throw new Error('boom');
    });
    sw.set(true);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    warn.mockRestore();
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
