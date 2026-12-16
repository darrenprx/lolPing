import { describe, expect, it } from 'vitest';
import {
  ANIM_REFUSED_MS, ANIM_RETRY_MS, ANIM_UNREACHABLE_MS, AnimScheduler, type Job,
} from '../../src/main/animScheduler';

function setup() {
  let t = 1000;
  const s = new AnimScheduler(() => t);
  const live = new Map<string, Job>();
  const next = s.next.bind(s);
  s.next = (full) => {
    const jobs = next(full);
    for (const j of jobs) live.set(`${j.peer}/${j.hash}`, j);
    return jobs;
  };
  // Settles the latest job started for (peer, hash), as the coordinator would with the one it got.
  const fin = (peer: string, hash: string, outcome: Parameters<AnimScheduler['done']>[1]) => {
    const j = live.get(`${peer}/${hash}`);
    if (j) s.done(j, outcome);
  };
  return { s, fin, live, advance: (ms: number) => { t += ms; } };
}

const peers = (...entries: [string, string[]][]) => entries.map(([peer, em]) => ({ peer, em }));
const names = (jobs: Job[]) => jobs.map((j) => `${j.peer}:${j.hash}`);
const bare = (jobs: Job[]) => jobs.map(({ peer, hash }) => ({ peer, hash }));

describe('AnimScheduler', () => {
  it('starts at most two jobs, one per member', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1']], ['c', ['c1']]));
    expect(names(s.next(false))).toEqual(['a:a1', 'b:b1']);
    expect(s.next(false)).toEqual([]);
    fin('a', 'a1', 'bound');
    expect(names(s.next(false))).toEqual(['a:a2']);
  });

  it('keeps one per member even when a free slot is left', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(false))).toEqual(['a:a1']);
    expect(s.next(false)).toEqual([]);
  });

  it('fetches the most recent placer first, then em order', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1', 'b2']], ['c', ['c1']]));
    s.placed('c', 'c1');
    s.placed('b', 'b2');
    expect(names(s.next(false))).toEqual(['b:b1', 'c:c1']);
  });

  it('breaks recency ties by call order when placements share a millisecond', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']], ['c', ['c1']]));
    s.placed('b', 'b1');
    s.placed('a', 'a1');
    expect(names(s.next(false))).toEqual(['a:a1', 'b:b1']);
  });

  it('prefers a later placement over an earlier one', () => {
    const { s, fin, advance } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']], ['c', ['c1']]));
    s.placed('c', 'c1');
    advance(5);
    s.placed('b', 'b1');
    expect(names(s.next(false))).toEqual(['b:b1', 'c:c1']);
  });

  it('retries a failure after 10 s and 60 s, then never again this session', () => {
    const { s, fin, advance } = setup();
    const job = { peer: 'a', hash: 'a1' };
    s.update(peers(['a', ['a1']]));
    expect(bare(s.next(false))).toEqual([job]);
    fin('a', 'a1', 'failed');
    advance(ANIM_RETRY_MS[0] - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(bare(s.next(false))).toEqual([job]);
    fin('a', 'a1', 'failed');
    advance(ANIM_RETRY_MS[1] - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(bare(s.next(false))).toEqual([job]);
    fin('a', 'a1', 'failed');
    advance(10 * 60_000);
    expect(s.next(false)).toEqual([]);
  });

  it('measures a retry wait from the done call, not from the start', () => {
    const { s, fin, advance } = setup();
    const job = { peer: 'a', hash: 'a1' };
    s.update(peers(['a', ['a1']]));
    s.next(false);
    advance(30_000);
    fin('a', 'a1', 'failed');
    advance(ANIM_RETRY_MS[0] - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(bare(s.next(false))).toEqual([job]);
  });

  it('lets other hashes of the member go ahead while one waits to retry', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    s.next(false);
    fin('a', 'a1', 'failed');
    expect(names(s.next(false))).toEqual(['a:a2']);
  });

  it('holds off every still of a member whose TCP never connected, while others go ahead', () => {
    const { s, fin, advance } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1', 'b2']]));
    expect(names(s.next(false))).toEqual(['a:a1', 'b:b1']);
    fin('a', 'a1', 'unreachable');
    fin('b', 'b1', 'bound');
    expect(names(s.next(false))).toEqual(['b:b2']); // a2 waits with a1
    fin('b', 'b2', 'bound');
    advance(ANIM_UNREACHABLE_MS - 1);
    expect(s.next(false)).toEqual([]);
    advance(1);
    expect(names(s.next(false))).toEqual(['a:a1']);
  });

  it('counts an unreachable member as a failure of that still, so it is given up after three', () => {
    const { s, fin, advance } = setup();
    s.update(peers(['a', ['a1']]));
    for (let i = 0; i < 3; i++) {
      expect(names(s.next(false))).toEqual(['a:a1']);
      fin('a', 'a1', 'unreachable');
      advance(ANIM_UNREACHABLE_MS);
    }
    advance(10 * 60_000);
    expect(s.next(false)).toEqual([]);
  });

  it('holds off a member who refused for a short while, and never gives a still up for refusals', () => {
    const { s, fin, advance } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    s.placed('a', 'a1');
    for (let i = 0; i < 5; i++) {
      expect(names(s.next(false))).toEqual(['a:a1']);
      fin('a', 'a1', 'refused');
      advance(ANIM_REFUSED_MS - 1);
      expect(s.next(false)).toEqual([]); // a2 waits too
      advance(1);
    }
    // The refusals counted nothing: three real failures still go before the still is given up.
    for (const wait of [...ANIM_RETRY_MS, 0]) {
      expect(names(s.next(true))).toEqual(['a:a1']);
      fin('a', 'a1', 'failed');
      advance(wait);
    }
    expect(s.next(true)).toEqual([]);
  });

  it('forgets a member back-off on memberGone and on reset', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    s.next(false);
    fin('a', 'a1', 'unreachable');
    s.memberGone('a');
    expect(names(s.next(false))).toEqual(['a:a1']);
    fin('a', 'a1', 'unreachable');
    s.reset();
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(false))).toEqual(['a:a1']);
  });

  it('never asks again after none or bound', () => {
    const { s, fin, advance } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    s.next(false);
    fin('a', 'a1', 'none');
    fin('b', 'b1', 'bound');
    advance(10 * 60_000);
    expect(s.next(false)).toEqual([]);
    expect(s.bound('b', 'b1')).toBe(true);
    expect(s.bound('a', 'a1')).toBe(false);
  });

  it('hands a cancelled job out again at once, however many times it is cancelled', () => {
    const { s, fin } = setup();
    const job = { peer: 'a', hash: 'a1' };
    s.update(peers(['a', ['a1']]));
    for (let i = 0; i < 3; i++) {
      expect(bare(s.next(false))).toEqual([job]);
      fin('a', 'a1', 'cancelled');
    }
    expect(bare(s.next(false))).toEqual([job]);
    fin('a', 'a1', 'failed');
    expect(s.next(false)).toEqual([]);
  });

  it('with a full cache starts only jobs a placement asked for', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1']]));
    expect(s.next(true)).toEqual([]);
    s.placed('a', 'a2');
    expect(names(s.next(true))).toEqual(['a:a2']);
    expect(names(s.next(false))).toEqual(['b:b1']);
  });

  it('spends a placement once its job binds or finds none, so only a new placement asks again', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']]));
    s.placed('a', 'a1');
    expect(names(s.next(true))).toEqual(['a:a1']);
    fin('a', 'a1', 'bound');
    s.unbind('a', 'a1'); // its original was evicted
    expect(s.next(true)).toEqual([]);
    s.placed('a', 'a1');
    expect(names(s.next(true))).toEqual(['a:a1']);

    s.placed('a', 'a2');
    fin('a', 'a1', 'bound');
    expect(names(s.next(true))).toEqual(['a:a2']);
    fin('a', 'a2', 'none');
    expect(names(s.next(false))).toEqual([]);
  });

  it('leaves no want behind when a placed key is already bound', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']]));
    s.next(false);
    fin('a', 'a1', 'bound');
    s.placed('a', 'a1');
    s.unbind('a', 'a1'); // evicted later
    expect(s.next(true)).toEqual([]);
    expect(names(s.next(false))).toEqual(['a:a1']);
  });

  it('drops a pending want on unbind, so an eviction never turns an old placement into a fetch', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']]));
    s.placed('a', 'a1'); // placed, but another fetch binds it first
    s.unbind('a', 'a1');
    expect(s.next(true)).toEqual([]);
    s.placed('a', 'a1'); // a real new placement asks again
    expect(names(s.next(true))).toEqual(['a:a1']);
  });

  it('remembers a placement for a hash the member announces later', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']]));
    s.placed('a', 'a2');
    expect(s.next(true)).toEqual([]);
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(true))).toEqual(['a:a2']);
  });

  it('forgets queued work for a member update leaves out, but not their bindings', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1', 'a2']], ['b', ['b1']]));
    s.next(false);
    fin('a', 'a1', 'bound');
    fin('b', 'b1', 'cancelled');
    s.update(peers(['b', ['b1']]));
    expect(names(s.next(false))).toEqual(['b:b1']);
    fin('b', 'b1', 'bound');
    expect(s.next(false)).toEqual([]);
    expect(s.bound('a', 'a1')).toBe(true);
    s.update(peers(['a', ['a1', 'a2']]));
    expect(names(s.next(false))).toEqual(['a:a2']);
  });

  it('keeps a job in flight after its member leaves the list until it is done', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']], ['c', ['c1']]));
    s.next(false);
    s.update(peers(['c', ['c1']]));
    expect(s.next(false)).toEqual([]);
    fin('a', 'a1', 'cancelled');
    expect(names(s.next(false))).toEqual(['c:c1']);
  });

  it('fetches again after unbind', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']]));
    s.next(false);
    fin('a', 'a1', 'bound');
    expect(s.next(false)).toEqual([]);
    s.unbind('a', 'a1');
    expect(s.bound('a', 'a1')).toBe(false);
    expect(names(s.next(false))).toEqual(['a:a1']);
  });

  it('forgets everything about a member on memberGone and everything on reset', () => {
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    s.next(false);
    fin('a', 'a1', 'none');
    fin('b', 'b1', 'bound');
    s.memberGone('a');
    expect(names(s.next(false))).toEqual(['a:a1']);
    fin('a', 'a1', 'bound');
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
    const { s, fin } = setup();
    s.update(peers(['a', ['a1']], ['b', ['b1']]));
    s.placed('b', 'b1');
    s.next(false);
    fin('b', 'b1', 'failed');
    s.memberGone('b');
    fin('a', 'a1', 'bound');
    expect(names(s.next(false))).toEqual(['b:b1']);
  });

  it.each(['bound', 'none', 'failed'] as const)(
    'leaves no state when a %s result arrives after its member was forgotten',
    (outcome) => {
      const { s, advance } = setup();
      s.update(peers(['a', ['a1']]));
      const [old] = s.next(false);
      s.memberGone('a');
      s.done(old, outcome);
      expect(s.bound('a', 'a1')).toBe(false);
      advance(1);
      expect(names(s.next(false))).toEqual(['a:a1']);
    },
  );

  it('starts a returning member while the old fetch runs and is not freed by its late done', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']]));
    const [old] = s.next(false);
    s.memberGone('a');
    const [fresh] = s.next(false);
    expect(names([fresh])).toEqual(['a:a1']);
    s.done(old, 'bound');
    expect(s.bound('a', 'a1')).toBe(false);
    expect(s.next(false)).toEqual([]);
    s.done(fresh, 'bound');
    expect(s.bound('a', 'a1')).toBe(true);
  });

  it('ignores the result of a fetch started before reset, even after the same member rejoins', () => {
    const { s } = setup();
    s.update(peers(['a', ['a1']]));
    const [old] = s.next(false);
    s.reset();
    s.update(peers(['a', ['a1']]));
    const [fresh] = s.next(false);
    s.done(old, 'none');
    expect(s.next(false)).toEqual([]);
    s.done(fresh, 'failed');
    expect(s.bound('a', 'a1')).toBe(false);
  });
});
