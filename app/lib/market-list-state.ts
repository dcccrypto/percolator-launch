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
