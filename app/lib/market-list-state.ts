/**
 * RC8.4: small shared state of the market list, kept out of lib/market-registry.ts so routes can read it without
 * pulling the registry (and its Supabase client) into every importer.
 *  - which slabs a good read PROVED gone (CloseSlab tombstone, or an account owned by another program);
 *  - which row lists were answered from a last-good copy, and the time of that copy.
 */
const knownGone = new Set<string>();
export const KNOWN_GONE_MAX = 200;

export function rememberGoneSlab(slab: string): void {
  if (knownGone.size < KNOWN_GONE_MAX) knownGone.add(slab);
}
/** True when a good read proved this slab closed. */
export function isKnownGoneSlab(slab: string): boolean {
  return knownGone.has(slab);
}
export function knownGoneSlabs(): string[] {
  return [...knownGone];
}
export function resetKnownGoneSlabs(): void {
  knownGone.clear();
}

const staleAtByRows = new WeakMap<object, number>();
/** Tag a row list as a copy made at `at` (ms). */
export function tagStaleRows<T extends object>(rows: T, at: number): T {
  staleAtByRows.set(rows, at);
  return rows;
}
/** The time of the last-good copy the list came from, or null for a live list. */
export function marketRowsStaleAt(rows: unknown): number | null {
  return rows && typeof rows === "object" ? staleAtByRows.get(rows) ?? null : null;
}

/**
 * RC9 (council r2 #6): a small LRU (Map insertion order = recency). get() refreshes; set() evicts the oldest past `max`.
 */
export interface LruMemo<V> { get(k: string): V | undefined; set(k: string, v: V): void; readonly size: number; clear(): void }
export function createLruMemo<V>(max: number): LruMemo<V> {
  const m = new Map<string, V>();
  return {
    get(k) {
      const v = m.get(k);
      if (v !== undefined) { m.delete(k); m.set(k, v); }
      return v;
    },
    set(k, v) {
      m.delete(k);
      m.set(k, v);
      while (m.size > max) m.delete(m.keys().next().value as string);
    },
    get size() { return m.size; },
    clear() { m.clear(); },
  };
}

/** The most `q` / program_id combinations the discovery memo keeps. */
export const DISCOVERY_MEMO_MAX = 16;
/** Memo key, or null when the request is not worth memoising: a program id that is not base58, or a search text over 64 chars. */
export function discoveryMemoKey(programId: string | null, search: string | null): string | null {
  if (programId && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(programId)) return null;
  const q = (search ?? "").trim().toLowerCase();
  if (q.length > 64) return null;
  return `${programId ?? ""}|${q}`;
}
