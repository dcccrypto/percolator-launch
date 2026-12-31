import type { Commitment, Connection, PublicKey } from "@solana/web3.js";
import { RENT_PER_BYTE } from "./rent";

/**
 * Rent-exempt minimum for a new account of `bytes` data bytes, for the createAccount that funds it.
 *
 * web3.js `getMinimumBalanceForRentExemption` does NOT throw when the RPC errors (a rate-limited public RPC answers 429): it logs a
 * warning and returns 0. A createAccount with 0 lamports still succeeds, then the runtime deletes the empty account at the end of the
 * transaction: launch step 1 "landed" with no market on chain and step 2 failed with IllegalOwner (hosted walk 5, 21 Dec).
 * So one answer is never taken alone: it is compared with what is known. A whole number between the chain's price (2,575 a byte of size + 128, read 31 Dec) and the app's own
 * upper figure (5,080) is used and kept for a minute. Anything else, an error or silence: the app's figure, and nothing is kept. An account funded too high costs a little;
 * one funded under the chain's price is refused by the chain. A 0 or an error is asked once more first. Every place that asks for rent asks here.
 */
const RENT_RETRY_MS = 500, RENT_WAIT_MS = 4_000, RENT_KEPT_MS = 60_000;
/** the chain's price of a byte (with 128 bytes of overhead on every account) */
const CHAIN_PER_BYTE = 2_575;
const known = new Map<number, { v: number; at: number }>();
export const rentFloor = (bytes: number): number => (bytes + 128) * RENT_PER_BYTE;

export async function rentFor(conn: Pick<Connection, "getMinimumBalanceForRentExemption">, bytes: number): Promise<number> {
  const hit = known.get(bytes);
  if (hit !== undefined && Date.now() - hit.at < RENT_KEPT_MS) return hit.v;
  for (let i = 0; i < 2; i++) {
    let v = 0, silent = false, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      v = await Promise.race([conn.getMinimumBalanceForRentExemption(bytes), new Promise<number>((done) => { timer = setTimeout(() => { silent = true; done(0); }, RENT_WAIT_MS); })]);
    } catch { v = 0; } finally { clearTimeout(timer); }
    if (Number.isInteger(v) && v >= (bytes + 128) * CHAIN_PER_BYTE && v <= rentFloor(bytes)) { known.set(bytes, { v, at: Date.now() }); return v; }
    if (silent || v > 0) break; // silence or a wrong answer: not asked again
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
