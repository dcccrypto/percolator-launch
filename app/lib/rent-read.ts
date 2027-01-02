import type { Commitment, Connection, PublicKey } from "@solana/web3.js";
import { getNetwork } from "./config";
import { RENT_PER_BYTE } from "./rent";

/**
 * Rent-exempt minimum for a new account of `bytes` data bytes, for the createAccount that funds it.
 *
 * web3.js `getMinimumBalanceForRentExemption` does NOT throw when the RPC errors (a rate-limited public RPC answers 429): it logs a
 * warning and returns 0. A createAccount with 0 lamports still succeeds, then the runtime deletes the empty account at the end of the
 * transaction: launch step 1 "landed" with no market on chain and step 2 failed with IllegalOwner (hosted walk 5, 21 Dec).
 * So one answer is never taken alone: it is compared with what is known. A whole number between the chain's price (2,575 a byte of size + 128, read 31 Dec) and the app's own
 * upper figure (5,080) is used and kept for a minute. Anything else, an error or silence: nothing is kept for the size, and the price of a byte that a good answer gave last on this page
 * (a whole one: rent is a price times the bytes) is used, which is what the page counted the SOL it showed with; before any good answer, the app's figure. An account funded too high costs a little; one funded under the chain's price
 * (it was raised since that answer) is refused by the chain. Before that, one more is asked: on the devnet page, which reads through the app's own address, the
 * public node straight from the browser (another way to the chain); elsewhere the same node once more after a 0 or an error. Every place that asks for rent asks here.
 */
const RENT_RETRY_MS = 500, RENT_WAIT_MS = 4_000, RENT_KEPT_MS = 60_000;
/** the chain's price of a byte (with 128 bytes of overhead on every account) */
const CHAIN_PER_BYTE = 2_575;
const known = new Map<number, { v: number; at: number }>();
/** what a byte cost in the last good answer, of whatever size; null before the first. Only an answer that is a whole price for its bytes says it: every true rent is one */
let heard: number | null = null;
export const rentFloor = (bytes: number): number => (bytes + 128) * RENT_PER_BYTE;
/** the lowest an account of `bytes` costs, at the chain's price of a byte */
export const rentLeast = (bytes: number): number => (bytes + 128) * CHAIN_PER_BYTE;
/** has a node said on this page what a byte costs? false: what rentFor answers without it is the app's upper figure */
export const rentWasSaid = (): boolean => heard !== null;
const believed = (v: number, bytes: number): boolean => Number.isInteger(v) && v >= (bytes + 128) * CHAIN_PER_BYTE && v <= rentFloor(bytes);

/** devnet's public node, and how long it is waited for */
const NEXT_NODE = "https://api.devnet.solana.com", NEXT_WAIT_MS = 2_000;
const hasNextNode = (conn: object): boolean => /\/api\/rpc(\?|$)/.test((conn as { rpcEndpoint?: string }).rpcEndpoint ?? "") && getNetwork() === "devnet";
/** 0 = it gave no rent */
async function askNext(bytes: number): Promise<number> {
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), NEXT_WAIT_MS);
  try {
    const res = await fetch(NEXT_NODE, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMinimumBalanceForRentExemption", params: [bytes] }), signal: stop.signal });
    const v: unknown = res.ok ? ((await res.json()) as { result?: unknown } | null)?.result : 0;
    return typeof v === "number" ? v : 0;
  } catch { return 0; } finally { clearTimeout(timer); }
}

export async function rentFor(conn: Pick<Connection, "getMinimumBalanceForRentExemption">, bytes: number): Promise<number> {
  const keep = (v: number) => { known.set(bytes, { v, at: Date.now() }); const per = v / (bytes + 128); if (Number.isInteger(per)) heard = per; return v; };
  const hit = known.get(bytes);
  if (hit !== undefined && Date.now() - hit.at < RENT_KEPT_MS) return hit.v;
  for (let i = 0; i < 2; i++) {
    let v = 0, silent = false, timer: ReturnType<typeof setTimeout> | undefined;
    try {
      v = await Promise.race([conn.getMinimumBalanceForRentExemption(bytes), new Promise<number>((done) => { timer = setTimeout(() => { silent = true; done(0); }, RENT_WAIT_MS); })]);
    } catch { v = 0; } finally { clearTimeout(timer); }
    if (believed(v, bytes)) return keep(v);
    if (hasNextNode(conn)) { const next = await askNext(bytes); if (believed(next, bytes)) return keep(next); break; }
    if (silent || v > 0) break; // silence or a wrong answer: not asked again
    if (i === 0) await new Promise((r) => setTimeout(r, RENT_RETRY_MS));
  }
  return heard === null ? rentFloor(bytes) : (bytes + 128) * heard;
}

/** lamports as a node states them: a whole number, not below nothing. Anything else is refused: no transfer and no limit is reckoned with it */
export function lamportsSaid(v: number, at: PublicKey): number {
  if (!Number.isInteger(v) || v < 0) throw new Error(`the node says that ${at.toBase58()} holds ${v} lamports: ask another node`);
  return v;
}
export const balanceAt = async (conn: Pick<Connection, "getBalance">, at: PublicKey, commitment: Commitment): Promise<number> => lamportsSaid(await conn.getBalance(at, commitment), at);

/** test hook: forget the session's known rents */
export const resetRentCache = () => { known.clear(); heard = null; };
