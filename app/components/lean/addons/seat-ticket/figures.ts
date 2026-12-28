/**
 * Figures the order box and the ruler show beside those of order.ts. Pure. Each one takes what the functions of the order have worked out already (seat/cost, seat/leverage, after-order) and only
 * takes it apart or puts it at another price: nothing of it goes into an order.
 */
import type { Expected } from "@/lib/engine/addons/seat/cost";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { perEightHours } from "@/lib/engine/slot-time";
import { priceText } from "../../kit/figures";
import { tokenLimitText, tokenUsd, type Per } from "@/lib/engine/per-token";

const U = 1_000_000n, BPS = 10_000n;
const abs = (v: bigint) => (v < 0n ? -v : v), cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;

/** a price as the box writes it: four digits that count, no unit (kit/figures.ts) */
export const boxPrice = (px: bigint, per: Per): string => priceText(tokenUsd(px, per));

/** a limit as it is signed, never stricter in words (per-token `tokenLimitText`), written like the prices beside it */
export const boxLimit = (px: bigint, buys: boolean, per: Per): string => tokenLimitText(px, buys, per).replace("$", "");

/** what stands behind a position, its money counted at `mark`, and where it ends */
export interface Behind { /** contracts, + long */ held: bigint; left: bigint; mark: bigint; liq: bigint | "none" | null }
/**
 * What a close of all of it would leave at the price `px`, funding aside: the money behind it and what the price did since `mark`. Closing pays no spread and no fee (seat/cost.ts), so nothing is
 * taken off. Past the liquidation nothing can be said: somebody else has closed it on the way.
 */
export function worthAt(b: Behind, px: bigint): bigint | null {
  if (px <= 0n || b.held === 0n || b.liq === null) return null;
  if (b.liq !== "none" && (b.held > 0n ? px <= b.liq : px >= b.liq)) return null;
  const v = b.left + (b.held * (px - b.mark)) / U; return v > 0n ? v : 0n;
}

export interface CostPart { id: "spread" | "size" | "fee" | "gap"; bps: bigint; usd: bigint }
/**
 * The cost of an order (`expectedFill`) in its parts, which add up to `cost.usd` to the atom: the spread and the size cost by their share of the distance between the fill and the price it is filled
 * from (`base`), the fee by the program's own sum on what opens, and what is left: the price the order is filled from is not the price now (below zero: in one's favour).
 */
export function costParts(cost: Expected, o: { base: bigint; qty: bigint; /** what of it opens */ added: bigint; mark: bigint; feeBps: bigint }): CostPart[] {
  const fee = o.added > 0n ? cdiv((o.mark > 0n ? o.mark : cost.px) * o.added * o.feeBps, U * BPS) : 0n, over = (abs(cost.px - o.base) * o.qty) / U, sum = cost.spreadBps + cost.crowdBps;
  const spread = sum > 0n ? (over * cost.spreadBps) / sum : 0n, size = sum > 0n ? over - spread : 0n, gap = cost.usd - fee - spread - size;
  return [{ id: "spread", bps: cost.spreadBps, usd: spread }, { id: "size", bps: cost.crowdBps, usd: size }, { id: "fee", bps: cost.feeBps, usd: fee }, { id: "gap", bps: cost.totalBps - cost.spreadBps - cost.crowdBps - cost.feeBps, usd: gap }];
}

/** Funding of a position of this value for one hour at the rate of now: above 0 = this side pays it. Null = not known; "none" = this market has none */
export function fundingHour(it: Pick<MarketItem, "funding">, buys: boolean, value: bigint): bigint | "none" | null {
  if (it.funding.kind === "none") return "none";
  if (it.funding.kind !== "relay") return null;
  const r = perEightHours(it.funding.rateE6), v = (value * abs(r)) / (8n * U); // longs pay when the rate is above 0
  return (r > 0n) === buys ? v : -v;
}

/** how far `to` is from `from`, in per cent with its sign */
export const awayPct = (to: bigint, from: bigint): number | null => (from > 0n ? (Number(to - from) / Number(from)) * 100 : null);
/** The price as `priceText` writes it, rounded towards `now`: a liquidation never reads further away than it is */
const nearer = (px: bigint, now: bigint, per: Per): string => {
  const v = tokenUsd(px, per); if (!(v > 0)) return boxPrice(px, per);
  const step = v >= 99.9995 ? 0.01 : v >= 9.99995 ? 0.001 : v >= 0.99995 ? 0.0001 : 10 ** (Math.floor(Math.log10(v)) - 3), n = v / step;
  return priceText((px <= now ? Math.ceil(n - 1e-6) : Math.floor(n + 1e-6)) * step);
};
/** "0.08853", "never", and "near 0" where it is under a hundredth of the price now */
export const liqWords = (liq: bigint | "none" | null, now: bigint, per: Per): string => (liq === null ? "–" : liq === "none" ? "never" : liq * 100n < now ? "near 0" : nearer(liq, now, per));
