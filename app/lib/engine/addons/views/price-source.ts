/** Where a market's price comes from and how it is smoothed, in two plain sentences (Market info on /trade). Nothing is claimed that the relay view does not carry. */
import type { MarketItem } from "./read";

const pct = (bps: bigint) => { const w = bps / 100n, f = bps % 100n; return f === 0n ? `${w}` : `${w}.${f.toString().padStart(2, "0").replace(/0$/, "")}`; };

export const priceSourceLine = (it: Pick<MarketItem, "priceSource">): string | null => (it.priceSource ? `Price source: ${it.priceSource}.` : null);

export function smoothingLine(it: Pick<MarketItem, "funding" | "smoothed">): string | null {
  const f = it.funding;
  if (f.kind !== "relay" || !f.smoothing || f.smoothing.alphaBps <= 0n) return null;
  const { alphaBps } = f.smoothing;
  const dev = f.smoothing.maxDevBps ?? 0n; // 0 = the relay does not clamp
  const clamp = dev > 0n ? `the feed price is first held to within ${pct(dev)}% of the current mark, then ` : "";
  return `Long-tail class: the mark is a smoothed price. On each update ${clamp}the mark moves ${pct(alphaBps)}% of the way to the feed price, so a short spike moves it only part of the way. The mark can lag a fast move.`;
}
