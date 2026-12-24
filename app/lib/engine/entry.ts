/**
 * The average entry price of an open position, from the wallet's fills. Core keeps no entry price: a position's own PnL restarts whenever it is settled.
 * Shown only when it can be proven: the fills must add up to exactly the size the chain holds. A fill the indexer has not read yet, a cut history, a liquidation
 * or a position moved in from elsewhere all break that sum, and then there is no entry price rather than a wrong one. Display only.
 */
export interface Fill { slab_address: string; side: "long" | "short" | null; size: string | number | null; price: number | null; is_liquidation?: boolean; kind?: string; leg_index: number; created_at?: string }
/** rows asked for; an answer this long may be cut */
export const FILLS_LIMIT = 500;

const E6 = 1_000_000n;
const abs = (x: bigint) => (x < 0n ? -x : x);

/** `fills` newest first (as the indexer answers), of one wallet, any markets. `held`: signed contracts on chain (6 decimals). Price in quote atoms per unit (6 decimals). */
export function averageEntry(fills: readonly Fill[] | undefined, market: string, held: bigint): bigint | null {
  if (!fills || held === 0n || fills.length >= FILLS_LIMIT) return null;
  let pos = 0n, cost = 0n; // cost = sum of size x price of what is still open
  for (let i = fills.length - 1; i >= 0; i--) {
    const f = fills[i];
    if (f.slab_address !== market) continue;
    if (f.is_liquidation || (f.kind ?? "trade") !== "trade" || f.side === null || f.size === null || f.price === null || !(f.price > 0)) return null;
    const q = abs(BigInt(f.size)), d = f.side === "long" ? q : -q, px = BigInt(Math.round(f.price * 1e6));
    if (pos === 0n || pos > 0n === d > 0n) cost += q * px; // opens or adds
    else if (q <= abs(pos)) cost -= (cost * q) / abs(pos); // reduces: the average stays
    else cost = (q - abs(pos)) * px; // turns round: what is left opened at this fill
    pos += d;
  }
  return pos === held ? cost / abs(pos) : null;
}

/** profit since entry at `mark`, before fees and funding: atoms, and hundredths of a percent of the entry value */
export function sinceEntry(held: bigint, entry: bigint, mark: bigint): { pnl: bigint; bps: bigint } {
  const pnl = (held * (mark - entry)) / E6, value = (abs(held) * entry) / E6;
  return { pnl, bps: value > 0n ? (pnl * 10_000n) / value : 0n };
}
