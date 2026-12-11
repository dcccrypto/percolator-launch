/** J10 r2: the header a fresh read carries (lib/fresh-read.ts). No imports: loaded by the batch transport and the /api/rpc route. */
export const FRESH_READ_HEADER = "x-percolator-fresh-read";

/** True when an incoming /api/rpc request asked for a fresh read (its own upstream trip: no cache, no in-flight join). */
export function isFreshReadRequest(headers: { get(name: string): string | null }): boolean {
  return headers.get(FRESH_READ_HEADER) === "1";
}
