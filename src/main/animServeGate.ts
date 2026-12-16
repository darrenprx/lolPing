/** Open connections one address may hold while we serve originals. */
export const SERVE_PER_IP_MAX = 2;
export const SERVE_TOTAL_MAX = 4;
/** Bytes of originals one address may be served per SERVE_WINDOW_MS. */
export const SERVE_BUDGET_BYTES = 50 * 1024 * 1024;
export const SERVE_WINDOW_MS = 10 * 60_000;

/**
 * The owner's limits on serving originals: connections per address and in total, bytes per address over a sliding
 * window. Bytes go by address, not peer id, so a new id or a rejoin doesn't bring a fresh budget.
 */
export class ServeGate {
  private readonly conns = new Map<string, number>();
  private total = 0;
  private readonly spent = new Map<string, { t: number; n: number }[]>();

  constructor(private readonly now: () => number, private readonly budget = SERVE_BUDGET_BYTES) {}

  /** Counts a new connection from `ip`, or false when it would go over a limit. */
  open(ip: string): boolean {
    const n = this.conns.get(ip) ?? 0;
    if (n >= SERVE_PER_IP_MAX || this.total >= SERVE_TOTAL_MAX) return false;
    this.conns.set(ip, n + 1);
    this.total++;
    return true;
  }

  close(ip: string): void {
    const n = this.conns.get(ip);
    if (!n) return;
    if (n === 1) this.conns.delete(ip);
    else this.conns.set(ip, n - 1);
    this.total--;
  }

  /** Records `bytes` about to be sent to `ip`; false, recording nothing, once it is at or over the budget. */
  spend(ip: string, bytes: number): boolean {
    if (this.overBudget(ip)) return false;
    const list = this.spent.get(ip) ?? [];
    list.push({ t: this.now(), n: bytes });
    this.spent.set(ip, list);
    return true;
  }

  /** Records a whole original of `bytes` for `ip` before any of it is sent; false, recording nothing, if it won't fit. */
  reserve(ip: string, bytes: number): boolean {
    if (this.used(ip) + bytes > this.budget) return false;
    const list = this.spent.get(ip) ?? [];
    list.push({ t: this.now(), n: bytes });
    this.spent.set(ip, list);
    return true;
  }

  overBudget(ip: string): boolean {
    return this.used(ip) >= this.budget;
  }

  /** Bytes sent to `ip` within the window, dropping older entries. */
  private used(ip: string): number {
    const list = this.spent.get(ip);
    if (!list) return 0;
    const since = this.now() - SERVE_WINDOW_MS;
    const live = list.filter((e) => e.t > since);
    if (!live.length) {
      this.spent.delete(ip);
      return 0;
    }
    this.spent.set(ip, live);
    return live.reduce((sum, e) => sum + e.n, 0);
  }
}
