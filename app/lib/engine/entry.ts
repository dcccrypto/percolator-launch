/**
 * The average entry price of an open position, from the wallet's fills. Core keeps no entry price: a position's own PnL restarts whenever it is settled.
 * The fills must add up to exactly the size the chain holds: a cut history, a liquidation or a position moved in from elsewhere break that sum, and then there is no
 * entry price. The sum alone is not proof (missing fills can cancel out): hooks/lean/useEntryPrices.ts adds what else must hold. Display only.
 */
export interface Fill { slab_address: string; side: "long" | "short" | null; size: string | number | null; price: number | null; is_liquidation?: boolean; kind?: string; leg_index: number; created_at?: string }
/** rows asked for; an answer this long may be cut */
export const FILLS_LIMIT = 500;

const E6 = 1_000_000n;
const abs = (x: bigint) => (x < 0n ? -x : x);

const signed = (f: Fill): bigint | null => (f.side === null || f.size === null ? null : f.side === "long" ? abs(BigInt(f.size)) : -abs(BigInt(f.size)));
/** what the fills of `market` add up to; null when one of them cannot be counted */
export function netOf(fills: readonly Fill[], market: string): bigint | null {
  let n = 0n;
  for (const f of fills) { if (f.slab_address !== market) continue; const q = signed(f); if (q === null) return null; n += q; }
  return n;
}

/** `fills` newest first (as the indexer answers), of one wallet, any markets. `held`: signed contracts on chain (6 decimals). Price in quote atoms per unit (6 decimals). */
export function averageEntry(fills: readonly Fill[] | undefined, market: string, held: bigint): bigint | null {
  if (!fills || held === 0n || fills.length >= FILLS_LIMIT) return null;
  let pos = 0n, cost = 0n, last: Fill | null = null, unsure = false; // cost = sum of size x price of what is still open
  for (let i = fills.length - 1; i >= 0; i--) {
    const f = fills[i];
    if (f.slab_address !== market) continue;
    const d = signed(f);
    if (f.is_liquidation || (f.kind ?? "trade") !== "trade" || d === null || f.price === null || !(f.price > 0)) return null;
    // times are whole seconds: a buy and a sell in the same second may have come in either order
    const together = last !== null && last.created_at === f.created_at;
    if (together && last!.side !== f.side) unsure = true; else if (!together && pos === 0n) unsure = false;
    last = f;
    const q = abs(d), px = BigInt(Math.round(f.price * 1e6));
    if (pos === 0n || pos > 0n === d > 0n) cost += q * px; // opens or adds
    else if (q <= abs(pos)) cost -= (cost * q) / abs(pos); // reduces: the average stays
    else cost = (q - abs(pos)) * px; // turns round: what is left opened at this fill
    pos += d;
  }
  return pos === held && !unsure ? cost / abs(pos) : null;
}

/** profit since entry at `mark`, before fees and funding: atoms, and hundredths of a percent of the entry value */
export function sinceEntry(held: bigint, entry: bigint, mark: bigint): { pnl: bigint; bps: bigint } {
  const pnl = (held * (mark - entry)) / E6, value = (abs(held) * entry) / E6;
  return { pnl, bps: value > 0n ? (pnl * 10_000n) / value : 0n };
}
