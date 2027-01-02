import { vi } from "vitest";

/**
 * A press leaves re-reads for later (1.5 s and, after an end, 10.5 s). In the app the cache outlives the page; in a test each page has a cache of its own, which goes with it, and a timer that is still
 * out then fails the run without belonging to any row. `keepTimers` in beforeEach, and what it returned in afterEach, before the cleanup.
 */
export function keepTimers(from = 1_000): () => void {
  const real = globalThis.setTimeout, out = new Set<ReturnType<typeof setTimeout>>();
  vi.stubGlobal("setTimeout", Object.assign((f: () => void, ms?: number, ...a: unknown[]) => { const t = real(f, ms, ...a as []); if ((ms ?? 0) >= from) out.add(t); return t; }, real));
  return () => { out.forEach((t) => clearTimeout(t)); out.clear(); vi.stubGlobal("setTimeout", real); };
}
