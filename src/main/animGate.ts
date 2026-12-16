/** Whether friends' animated originals move at all: lolPing not paused, Show friends' custom emotes on, the emotes feature on. */
export function animOn(f: { enabled: boolean; friendEmotes: boolean; emotesFeature: boolean }): boolean {
  return f.enabled && f.friendEmotes && f.emotesFeature;
}

/** The originals server listens only in an active room, and only while originals move. */
export function shouldServe(f: { inRoom: boolean; animOn: boolean }): boolean {
  return f.inRoom && f.animOn;
}

/** The overlay's lookup of a sender's original: none for our own placements, and none while originals are off. */
export function originalResolver(
  on: () => boolean, lookup: (peer: string, hash: string) => string | null,
): (from: string | null, hash: string) => string | null {
  return (from, hash) => (from !== null && on() ? lookup(from, hash) : null);
}

/**
 * Starts and stops the originals server once per change of what is wanted, so a port that is taken logs once rather than
 * on every room event. `changed` runs when the listener opened or closed, so the presence can say so at once.
 */
export class ServeSwitch {
  private wanted = false;

  constructor(private readonly server: { start(): Promise<boolean>; stop(): void }, private readonly changed: () => void) {}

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
    });
  }
}
