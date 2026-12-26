// A job covers one script and all its matching platforms. Its request count
// survives platform changes, but only unfinished reads occupy a network slot.
export const lxLimits = {
  concurrent: 8,
  total: 24,
  messages: 64,
  lookupMs: 8000,
  chainMs: 12000,
  requestMs: 4000,
} as const;

export class LxRequests {
  private readonly seen = new Set<number>();
  private admitted = 0;
  private readonly active = new Map<number, AbortController>();

  begin(key: number, allowed = true): AbortController | 'denied' | 'busy' | 'invalid' {
    if (!Number.isSafeInteger(key) || key <= 0 || this.seen.has(key) || this.seen.size >= lxLimits.messages) {
      return 'invalid';
    }
    this.seen.add(key);
    // Local denials consume the script message budget, never a network slot.
    if (!allowed) return 'denied';
    if (this.admitted >= lxLimits.total) return 'invalid';
    if (this.active.size >= lxLimits.concurrent) return 'busy';
    this.admitted++;
    const controller = new AbortController();
    this.active.set(key, controller);
    return controller;
  }

  complete(key: number) {
    this.active.delete(key);
  }

  abort(key: number) {
    const controller = this.active.get(key);
    this.active.delete(key);
    controller?.abort();
  }

  cancelPending() {
    for (const key of this.active.keys()) this.abort(key);
  }
}
