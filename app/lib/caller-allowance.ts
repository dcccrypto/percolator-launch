/**
 * A part of a shared outside quota for one caller, so nobody can use it up for everybody with made-up addresses. `max` per window and caller, in memory, per instance.
 * A caller without an address ("unknown") is not counted: that is not one caller, and everybody would share its part. The quota itself still bounds it.
 */
export function callerAllowance(max: number, windowMs = 60_000, maxKeys = 5_000): { take: (who: string, now?: number) => boolean; reset: () => void } {
  const hits = new Map<string, number[]>();
  return {
    take(who, now = Date.now()) {
      if (who === "unknown") return true;
      const mine = (hits.get(who) ?? []).filter((t) => now - t < windowMs), ok = mine.length < max;
      if (ok) mine.push(now);
      hits.delete(who);
      if (hits.size >= maxKeys) hits.delete(hits.keys().next().value!);
      hits.set(who, mine);
      return ok;
    },
    reset: () => hits.clear(),
  };
}
