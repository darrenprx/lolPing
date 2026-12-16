import { describe, expect, it } from 'vitest';
import { ANIM_RETRY_MS, AnimScheduler, type Job } from '../../src/main/animScheduler';

function setup() {
  let t = 1000;
  const s = new AnimScheduler(() => t);
  return { s, advance: (ms: number) => { t += ms; } };
}

const peers = (...entries: [string, string[]][]) => entries.map(([peer, em]) => ({ peer, em }));
const names = (jobs: Job[]) => jobs.map((j) => `${j.peer}:${j.hash}`);

describe('AnimScheduler', () => {
  it('starts at most two jobs, one per member', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1']], ['c', ['c1']]));
    expect(names(s.next(false))).toEqual(['a:a1', 'b:b1']);
    expect(s.next(false)).toEqual([]);
    s.done({ peer: 'a', hash: 'a1' }, 'bound');
    expect(names(s.next(false))).toEqual(['a:a2']);
  });

  it('keeps one per member even when a free slot is left', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(false))).toEqual(['a:a1']);
    expect(s.next(false)).toEqual([]);
  });

  it('fetches the most recent placer first, then em order', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1', 'b2']], ['c', ['c1']]));
    s.placed('c', 'c1');
    s.placed('b', 'b2');
    expect(names(s.next(false))).toEqual(['b:b1', 'c:c1']);
  });

  it('breaks recency ties by call order when placements share a millisecond', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']], ['c', ['c1']]));
    s.placed('b', 'b1');
    s.placed('a', 'a1');
    expect(names(s.next(false))).toEqual(['a:a1', 'b:b1']);
  });

  it('prefers a later placement over an earlier one', () => {
    const { s, advance } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']], ['c', ['c1']]));
    s.placed('c', 'c1');
    advance(5);
    s.placed('b', 'b1');
    expect(names(s.next(false))).toEqual(['b:b1', 'c:c1']);
  });

  it('retries a failure after 10 s and 60 s, then never again this session', () => {
    const { s, advance } = setup();
    const job = { peer: 'a', hash: 'a1' };
    s.update(peers(['a', ['a1']]));
    expect(s.next(false)).toEqual([job]);
    s.done(job, 'failed');
    advance(ANIM_RETRY_MS[0] - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(s.next(false)).toEqual([job]);
    s.done(job, 'failed');
    advance(ANIM_RETRY_MS[1] - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(s.next(false)).toEqual([job]);
    s.done(job, 'failed');
    advance(10 * 60_000);
    expect(s.next(false)).toEqual([]);
  });

  it('measures a retry wait from the done call, not from the start', () => {
    const { s, advance } = setup();
    const job = { peer: 'a', hash: 'a1' };
    s.update(peers(['a', ['a1']]));
    s.next(false);
    advance(30_000);
    s.done(job, 'failed');
    advance(ANIM_RETRY_MS[0] - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(s.next(false)).toEqual([job]);
  });

  it('lets other hashes of the member go ahead while one waits to retry', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    s.next(false);
    s.done({ peer: 'a', hash: 'a1' }, 'failed');
    expect(names(s.next(false))).toEqual(['a:a2']);
  });

  it('never asks again after none or bound', () => {
    const { s, advance } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    s.next(false);
    s.done({ peer: 'a', hash: 'a1' }, 'none');
    s.done({ peer: 'b', hash: 'b1' }, 'bound');
    advance(10 * 60_000);
    expect(s.next(false)).toEqual([]);
    expect(s.bound('b', 'b1')).toBe(true);
    expect(s.bound('a', 'a1')).toBe(false);
  });

  it('hands a cancelled job out again at once, however many times it is cancelled', () => {
    const { s } = setup();
    const job = { peer: 'a', hash: 'a1' };
    s.update(peers(['a', ['a1']]));
    for (let i = 0; i < 3; i++) {
      expect(s.next(false)).toEqual([job]);
      s.done(job, 'cancelled');
    }
    expect(s.next(false)).toEqual([job]);
    s.done(job, 'failed');
    expect(s.next(false)).toEqual([]);
  });

  it('with a full cache starts only jobs a placement asked for', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1']]));
    expect(s.next(true)).toEqual([]);
    s.placed('a', 'a2');
    expect(names(s.next(true))).toEqual(['a:a2']);
    expect(names(s.next(false))).toEqual(['b:b1']);
  });

  it('remembers a placement for a hash the member announces later', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']]));
    s.placed('a', 'a2');
    expect(s.next(true)).toEqual([]);
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(true))).toEqual(['a:a2']);
  });

  it('forgets queued work for a member update leaves out, but not their bindings', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1']]));
    s.next(false);
    s.done({ peer: 'a', hash: 'a1' }, 'bound');
    s.done({ peer: 'b', hash: 'b1' }, 'cancelled');
    s.update(peers(['b', ['b1']]));
    expect(names(s.next(false))).toEqual(['b:b1']);
    s.done({ peer: 'b', hash: 'b1' }, 'bound');
    expect(s.next(false)).toEqual([]);
    expect(s.bound('a', 'a1')).toBe(true);
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(false))).toEqual(['a:a2']);
  });

  it('keeps a job in flight after its member leaves the list until it is done', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']], ['c', ['c1']]));
    s.next(false);
    s.update(peers(['c', ['c1']]));
    expect(s.next(false)).toEqual([]);
    s.done({ peer: 'a', hash: 'a1' }, 'cancelled');
    expect(names(s.next(false))).toEqual(['c:c1']);
  });

  it('fetches again after unbind', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']]));
    s.next(false);
    s.done({ peer: 'a', hash: 'a1' }, 'bound');
    expect(s.next(false)).toEqual([]);
    s.unbind('a', 'a1');
    expect(s.bound('a', 'a1')).toBe(false);
    expect(names(s.next(false))).toEqual(['a:a1']);
  });

  it('forgets everything about a member on memberGone and everything on reset', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    s.next(false);
    s.done({ peer: 'a', hash: 'a1' }, 'none');
    s.done({ peer: 'b', hash: 'b1' }, 'bound');
    s.memberGone('a');
    expect(names(s.next(false))).toEqual(['a:a1']);
    s.done({ peer: 'a', hash: 'a1' }, 'bound');
    s.memberGone('b');
    expect(s.bound('b', 'b1')).toBe(false);
    expect(names(s.next(false))).toEqual(['b:b1']);
    s.reset();
    expect(s.bound('a', 'a1')).toBe(false);
    expect(s.next(false)).toEqual([]);
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    expect(names(s.next(false))).toEqual(['a:a1', 'b:b1']);
  });

  it('forgets retries and recency on memberGone', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    s.placed('b', 'b1');
    s.next(false);
    s.done({ peer: 'b', hash: 'b1' }, 'failed');
    s.memberGone('b');
    s.done({ peer: 'a', hash: 'a1' }, 'bound');
    expect(names(s.next(false))).toEqual(['b:b1']);
  });
});
