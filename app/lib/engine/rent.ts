import type { Connection } from "@solana/web3.js";
import { RENT_PER_BYTE } from "@/lib/rent";

/**
 * Rent-exempt minimum for a new account of `bytes` data bytes, for the createAccount that funds it.
 *
 * web3.js `getMinimumBalanceForRentExemption` does NOT throw when the RPC errors (a rate-limited public RPC answers 429): it logs a
 * warning and returns 0. A createAccount with 0 lamports still succeeds, then the runtime deletes the empty account at the end of the
 * transaction: launch step 1 "landed" with no market on chain and step 2 failed with IllegalOwner (hosted walk 5, 21 Dec).
 * So a 0 / non-positive / non-finite answer is retried once, then replaced by the known rate ((bytes + 128) x 5080): too low a
 * balance makes the transaction fail loudly (InsufficientFundsForRent), never silently drop the account. Good answers are kept for the session.
 */
const RENT_RETRY_MS = 500;
const known = new Map<number, number>();
export const rentFloor = (bytes: number): number => (bytes + 128) * RENT_PER_BYTE;

export async function rentFor(conn: Pick<Connection, "getMinimumBalanceForRentExemption">, bytes: number): Promise<number> {
  const hit = known.get(bytes);
  if (hit !== undefined) return hit;
  for (let i = 0; i < 2; i++) {
    let v = 0;
    try { v = await conn.getMinimumBalanceForRentExemption(bytes); } catch { v = 0; }
    if (Number.isFinite(v) && v > 0) { known.set(bytes, v); return v; }
    if (i === 0) await new Promise((r) => setTimeout(r, RENT_RETRY_MS));
  }
  return rentFloor(bytes);
}

/** test hook: forget the session's known rents */
export const resetRentCache = () => known.clear();
