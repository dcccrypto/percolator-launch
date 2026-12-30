/**
 * Per-key in-memory upload cooldown for logo upload routes (#3946).
 *
 * - Negative age (wall clock stepped backwards): stamp is unusable, treat as expired
 *   rather than locking out authenticated creators for the size of the clock step.
 * - Non-finite age (corrupt stamp): fail closed (limited).
 * - Bounded size: expired entries are swept on record, plus a hard entry cap.
 */
export interface UploadCooldown {
  isLimited(key: string): boolean;
  record(key: string): void;
  recordAt(key: string, stamp: number): void;
  size(): number;
}

export function createUploadCooldown(
  windowMs: number,
  now: () => number = Date.now,
  maxEntries = 1000,
): UploadCooldown {
  const stamps = new Map<string, number>();

  function sweep(t: number) {
    for (const [k, v] of stamps) {
      const age = t - v;
      if (Number.isFinite(age) && (age < 0 || age >= windowMs)) stamps.delete(k);
    }
    while (stamps.size > maxEntries) {
      const first = stamps.keys().next();
      if (first.done) break;
      stamps.delete(first.value);
    }
  }

  return {
    isLimited(key) {
      const last = stamps.get(key);
      if (last === undefined) return false;
      const age = now() - last;
      if (!Number.isFinite(age)) return true;
      if (age < 0) return false;
      return age < windowMs;
    },
    record(key) {
      this.recordAt(key, now());
    },
    recordAt(key, stamp) {
      stamps.delete(key);
      stamps.set(key, stamp);
      sweep(now());
    },
    size: () => stamps.size,
  };
}
