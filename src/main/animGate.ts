/** Whether friends' animated originals move at all: not paused, friends' custom emotes on, the emotes feature on. */
export function animOn(f: { enabled: boolean; friendEmotes: boolean; emotesFeature: boolean }): boolean {
  return f.enabled && f.friendEmotes && f.emotesFeature;
}

/** The originals server listens only in an active room, with rooms on, and only while originals move. */
export function shouldServe(f: { inRoom: boolean; roomsFeature: boolean; animOn: boolean }): boolean {
  return f.inRoom && f.roomsFeature && f.animOn;
}

/** A member can only ask us to fetch what they announced; any other ref they place is ignored. */
export function isAnnounced(
  peers: readonly { peer: string; em: readonly string[] }[], peer: string, hash: string,
): boolean {
  return peers.some((p) => p.peer === peer && p.em.includes(hash));
}

export interface AnimSyncState {
  room: string | null;
  on: boolean;
}

export interface AnimSyncPlan {
  next: AnimSyncState;
  /** Forget every transfer and wanted original: the room changed. */
  leave: boolean;
  /** Read our own animated originals ahead: we are now in a room. */
  warm: boolean;
  /** Run the scheduler now: originals switched on or off. */
  tick: boolean;
  serve: boolean;
}

/** What to do after the room, the pause or a switch changed: nothing carries over between rooms. */
export function planAnimSync(
  prev: AnimSyncState, cur: { room: string | null; phase: string; on: boolean; roomsFeature: boolean },
): AnimSyncPlan {
  const roomChanged = cur.room !== prev.room;
  return {
    next: { room: cur.room, on: cur.on },
    leave: roomChanged,
    warm: roomChanged && cur.room !== null,
    tick: cur.on !== prev.on,
    serve: shouldServe({ inRoom: cur.phase === 'active', roomsFeature: cur.roomsFeature, animOn: cur.on }),
  };
}

/** The overlay's lookup of a sender's original: none for our own placements, and none while originals are off. */
export function originalResolver(
  on: () => boolean, lookup: (peer: string, hash: string) => string | null,
): (from: string | null, hash: string) => string | null {
  return (from, hash) => (from !== null && on() ? lookup(from, hash) : null);
}

/**
 * Starts and stops the originals server once per change of what is wanted, so a port that is taken logs once rather
 * than on every room event. `changed` runs when the listener opened or closed, so the presence can say so at once.
 */
export class ServeSwitch {
  private wanted = false;

  constructor(
    private readonly server: { start(): Promise<boolean>; stop(): void },
    private readonly changed: () => void,
  ) {}

  set(want: boolean): void {
    if (want === this.wanted) return;
    this.wanted = want;
    if (want) this.open();
    else {
      this.server.stop(); // also cancels a start still in flight
      this.changed();
    }
  }

  /** After sleep the listener may be dead: listen afresh, but only when serving is wanted. */
  resume(): void {
    if (!this.wanted) return;
    this.server.stop();
    this.open();
  }

  private open(): void {
    void this.server.start().then((ok) => {
      if (ok && this.wanted) this.changed();
    }).catch((err: unknown) => console.warn('[anim] serve switch failed:', err instanceof Error ? err.message : err));
  }
}
