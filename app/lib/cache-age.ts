/**
 * Age and freshness checks for Date.now()-stamped caches (#3945, #3923, #3924).
 * A negative age means the wall clock stepped backwards since the entry was written;
 * treat it as expired (Infinity / not fresh) instead of pinning stale data.
 */
export function cacheAgeMs(at: number, now: number = Date.now()): number {
  const age = now - at;
  return age >= 0 ? age : Infinity;
}

export function isFreshAge(at: number, ttlMs: number, now: number = Date.now()): boolean {
  const age = now - at;
  return age >= 0 && age < ttlMs;
}
