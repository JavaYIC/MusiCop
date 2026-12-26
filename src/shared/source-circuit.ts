const failureWindow = 60_000;
const initialPause = 30_000;
const maximumPause = 5 * 60_000;

interface Health {
  lastFailure?: number;
  pause: number;
  until: number;
  probing: boolean;
}

type Complete = (failureStatus?: number) => void;

// One circuit per service, independent of track mappings and session credentials.
// No background timers or synthetic requests: the next real lookup tests recovery.
export class SourceCircuit<Key> {
  private readonly entries = new Map<Key, Health>();

  constructor(private readonly now: () => number = Date.now) {}

  begin(source: Key, signal: AbortSignal): Complete | undefined {
    const state = this.entries.get(source) ?? { until: 0, pause: 0, probing: false };
    if (signal.aborted || state.probing || state.until > this.now()) return;
    this.entries.set(source, state);
    const recovering = state.pause > 0;
    const release = () => { state.probing = false; };
    if (recovering) {
      state.probing = true;
      signal.addEventListener('abort', release, { once: true });
    }

    let settled = false;
    return status => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', release);
      // A late, explicit block still counts. Old successes may not undo a newer block.
      if (status === 429 || status === 403) {
        this.entries.set(source, { until: this.now() + maximumPause, pause: maximumPause, probing: false });
        return;
      }
      if (signal.aborted || this.entries.get(source) !== state) return;
      if (recovering) release();
      if (status === undefined) {
        state.lastFailure = undefined;
        state.pause = state.until = 0;
        return;
      }
      const time = this.now();
      if (!recovering && (state.lastFailure === undefined || time - state.lastFailure > failureWindow)) {
        state.lastFailure = time;
        return;
      }
      const pause = Math.min(maximumPause, state.pause ? state.pause * 2 : initialPause);
      this.entries.set(source, { until: time + pause, pause, probing: false });
    };
  }
}
