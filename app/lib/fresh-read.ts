/**
 * J10 round 2 (council job910-4034 finding 1): a read that is PROVABLY its own trip to the chain.
 *
 * The app's shared Connection goes through lib/batchRpc.ts, which joins an identical in-flight read, and /api/rpc, which caches
 * getMultipleAccounts for 1 s and coalesces identical in-flight requests. Both are right for page polls and wrong for the one read
 * whose job is to prove that the confirm screen's prefetch still matches the chain: an identical request is answered with the
 * prefetch's own response, and the order compares the prefetch with itself.
 *
 * `freshReadConnection(c)` is a second Connection to the same endpoint that
 *  - has no batching middleware (each call is its own HTTP request, never joined in the browser), and
 *  - sends `FRESH_READ_HEADER: 1`, which /api/rpc honours by skipping its response cache (read and write) and in-flight coalescing
 *    for that request (app/api/rpc/route.ts). Nothing else about the request changes: same method, params, upstream and rate limit.
 * It is used only for reads that must start after a click (the order's verify read and the busy-side re-read).
 */
import { Connection } from "@solana/web3.js";

import { FRESH_READ_HEADER } from "@/lib/fresh-read-header";
export { FRESH_READ_HEADER, isFreshReadRequest } from "@/lib/fresh-read-header";

const cache = new Map<string, Connection>();

/**
 * The fresh-read Connection for `c`'s endpoint. A test double that is not a web3.js Connection (unit tests inject plain objects)
 * is returned unchanged; the transport guarantee is pinned by app/__tests__/lib/fresh-read-transport.test.ts on the real stack.
 */
export function freshReadConnection<C>(c: C): C {
  if (!(c instanceof Connection)) return c;
  const endpoint = c.rpcEndpoint;
  let f = cache.get(endpoint);
  if (!f) {
    f = new Connection(endpoint, {
      commitment: c.commitment ?? "confirmed",
      httpHeaders: { [FRESH_READ_HEADER]: "1" },
      // No `fetch` override: the batching middleware is not in this path. The order's reads retry themselves (one retry).
      disableRetryOnRateLimit: true,
    });
    cache.set(endpoint, f);
  }
  return f as unknown as C;
}

/** Test hook. */
export function __resetFreshReadConnections(): void {
  cache.clear();
}
