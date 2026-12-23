/**
 * Where a market's price comes from and, for the long-tail class, how it is smoothed, in two plain sentences (shown in Market info on /trade).
 * The smoothing rule is the relay's `smoothSource` (FeedRelay): the feed price is first held within maxDevBps of the current mark, then the mark moves
 * alphaBps of the way to it. Nothing is claimed that the relay view does not carry: no feed symbol = no source sentence, no smoothing view = none.
 */
import type { MarketItem } from "./read";

const pct = (bps: bigint) => { const w = bps / 100n, f = bps % 100n; return f === 0n ? `${w}` : `${w}.${f.toString().padStart(2, "0").replace(/0$/, "")}`; };

export function priceSourceLine(it: Pick<MarketItem, "asset" | "funding" | "priceSource">): string | null {
  if (it.priceSource) return `Price source: ${it.priceSource}.`;
  if (!it.asset || it.funding.kind !== "relay") return null;
  return `Price source: the ${it.asset} feed from Pyth, relayed on chain.`;
}

export function smoothingLine(it: Pick<MarketItem, "funding" | "smoothed">): string | null {
  const f = it.funding;
  if (f.kind !== "relay" || !f.smoothing || f.smoothing.alphaBps <= 0n) return null;
  const { alphaBps } = f.smoothing;
  const dev = f.smoothing.maxDevBps ?? 0n; // 0 = the relay does not clamp
  const clamp = dev > 0n ? `the feed price is first held to within ${pct(dev)}% of the current mark, then ` : "";
  return `Long-tail class: the mark is a smoothed price. On each update ${clamp}the mark moves ${pct(alphaBps)}% of the way to the feed price, so a short spike cannot liquidate you. The mark can lag a fast move.`;
}
