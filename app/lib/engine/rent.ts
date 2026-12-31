import type { Commitment, Connection, PublicKey } from "@solana/web3.js";
import { RENT_PER_BYTE } from "@/lib/rent";

/**
 * Rent-exempt minimum for a new account of `bytes` data bytes, for the createAccount that funds it.
 *
 * web3.js `getMinimumBalanceForRentExemption` does NOT throw when the RPC errors (a rate-limited public RPC answers 429): it logs a
 * warning and returns 0. A createAccount with 0 lamports still succeeds, then the runtime deletes the empty account at the end of the
 * transaction: launch step 1 "landed" with no market on chain and step 2 failed with IllegalOwner (hosted walk 5, 21 Dec).
 * So a 0 / non-positive / non-finite answer is retried once, then replaced by the known rate ((bytes + 128) x 5080): too low a
 * balance makes the transaction fail loudly (InsufficientFundsForRent), never silently drop the account. Good answers are kept for the session.
 *
 * An answer above twice the known rate is not taken either: what is sent for rent can be kept by whoever owns the account. Nothing below the known rate is refused: the chain's
 * own rent can be lower (2,575 a byte on 31 Dec), and the chain itself refuses an account that holds something but less than its rent. Every place that asks for rent asks here.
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
    if (v > 0 && v <= 2 * rentFloor(bytes)) { known.set(bytes, v); return v; }
    if (v > 0) break; // a wrong answer: not asked again
    if (i === 0) await new Promise((r) => setTimeout(r, RENT_RETRY_MS));
  }
  return rentFloor(bytes);
}

/** lamports as a node states them: a whole number, not below nothing. Anything else is refused: no transfer and no limit is reckoned with it */
export function lamportsSaid(v: number, at: PublicKey): number {
  if (!Number.isInteger(v) || v < 0) throw new Error(`the node says that ${at.toBase58()} holds ${v} lamports: ask another node`);
  return v;
}
export const balanceAt = async (conn: Pick<Connection, "getBalance">, at: PublicKey, commitment: Commitment): Promise<number> => lamportsSaid(await conn.getBalance(at, commitment), at);

/** test hook: forget the session's known rents */
export const resetRentCache = () => known.clear();
