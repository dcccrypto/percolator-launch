/**
 * Sleep between price cycles that a stream change can cut short (perf-1208 review B1).
 *
 * The old inline version armed a new coalesce timer on every change, and a leftover timer from the previous
 * sleep cleared the NEXT sleep's `wake`, so stream mode priced every safety period (5 s) instead of on change.
 * Here each sleep has its own `done`; `wake` only ever ends the sleep that installed it, and a burst of changes
 * arms one coalesce timer.
 */
export interface Sleeper {
  /** Sleep up to `ms`. Ends early, `coalesceMs` after the first change signalled through `signal()` or already pending. */
  sleep(ms: number, coalesceMs: number, pending: () => boolean): Promise<void>;
  signal(): void;
}

export function createSleeper(): Sleeper {
  let wake: (() => void) | null = null;
  return {
    signal() {
      wake?.();
    },
    sleep(ms, coalesceMs, pending) {
      return new Promise<void>((resolve) => {
        let co: ReturnType<typeof setTimeout> | null = null;
        const t = setTimeout(done, ms);
        function done() {
          clearTimeout(t);
          if (co) clearTimeout(co);
          if (wake === arm) wake = null; // never clear a later sleep's wake
          resolve();
        }
        const arm = () => {
          if (!co) co = setTimeout(done, coalesceMs);
        };
        wake = arm;
        if (pending()) arm();
      });
    },
  };
}
