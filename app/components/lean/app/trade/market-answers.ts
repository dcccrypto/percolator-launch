/**
 * The five questions of a trader (can I get in, what does it cost, how much can I lose, can I get out, who is behind it) answered from what the page has read. Pure.
 * Nothing is worked out here that an order is made from: the room, the leverage and the liquidation line are those of the order box. Not known is null and shown as a dash, never as zero.
 */
import { largestOpen, marketLeverage, opening, qtyForLever, type Lever } from "@/lib/engine/addons/seat/leverage";
import { slotsToText } from "@/lib/engine/slot-time";
import { limitsView, withCap, xs, type LimitsInput, type LimitsView } from "@/lib/engine/addons/views/limits";
import { isMarketStale, staleLine } from "@/lib/engine/addons/views/market-stale";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { tradeBlockReason } from "@/lib/engine/addons/views/enable";
import { openBlockLine, priceGone } from "@/lib/engine/addons/views/user-price";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { withinCore } from "../../addons/seat-ticket/pool";

const U = 1_000_000n, BPS = 10_000;
/** less than the smallest order (seat-ticket/pool.ts): nobody can open there */
const FULL = 5_000_000n;
export const leverX = (x100: bigint): string => xs(x100).replace("x", "×");
export const inputOf = (it: MarketItem): LimitsInput | null => (it.limitsInput ? withCap(it.limitsInput, it.tokenPrice) : null);

/** why nothing new can be opened now, or null */
export function whyShut(it: MarketItem, limits: LimitsView | null): string | null {
  if (marketGroup(it) === "ended") return "This market has ended.";
  if (it.trading && it.trading.stage !== "ready") return tradeBlockReason(it.trading);
  if (isMarketStale(it)) return staleLine(it);
  if (it.halted) return "Opening is paused on this market.";
  const line = openBlockLine(it); if (line) return line;
  if (limits && limits.ageGateSlotsLeft > 0n) return `New positions open in about ${slotsToText(limits.ageGateSlotsLeft)}.`;
  // where the page has no order box (LeanTrade), in the same words
  return it.bySeat ? null : "This market takes no orders.";
}

/**
 * How far the market's price has to go against a position of `x100` leverage until it can be liquidated, in per cent: the smaller of the two sides (a short's), rounded down.
 * The money behind a position is 1/leverage of it, and the line is `lineBps` of what it is worth then: 1/L - d = line x (1 + d). Null: no such move is known.
 */
export function moveToLine(x100: bigint, lineBps: bigint): number | null {
  if (x100 <= 0n || lineBps <= 0n) return null;
  const line = Number(lineBps) / BPS, d = (100 / Number(x100) - line) / (1 + line);
  return d > 0 ? Math.floor(d * 100 + 1e-9) : null;
}

export interface Answers {
  shut: string | null; ended: boolean; /** no price that a close could fill at */ noPrice: boolean; /** Details lists closes that others can bring about */ earlyClose: boolean;
  /** in quote atoms; null = not known */ roomLong: bigint | null; roomShort: bigint | null; longUsed: bigint | null; shortUsed: bigint | null;
  leverX100: bigint | null; leverWhy: string | null;
  /** spread and fee, on the size of the position: the least opening costs (a big order or a price gap adds) */ openBps: bigint | null; /** the same in money, for an example that this market takes */ example: Example | null;
  line: bigint | null; move: number | null; vault: bigint | null; insurance: bigint | null;
}
export function answersOf(it: MarketItem): Answers {
  const input = inputOf(it), raw = input && input !== it.limitsInput ? limitsView(input) : it.limits, limits = raw && withinCore(raw, it), worth = (units: bigint) => (units * it.markPrice) / U;
  const lever = input ? marketLeverage(input) : null, line = closeLineOf(it), fee = it.margins?.tradeFeeBps, spread = limits?.spreadBps;
  return {
    shut: whyShut(it, limits), ended: marketGroup(it) === "ended", noPrice: isMarketStale(it) || it.priceCheck === "old" || it.priceCheck === "no-price" || (!!it.tokenPrice && priceGone(it.tokenPrice)), earlyClose: !!input?.book,
    roomLong: limits && worth(limits.roomBuy), roomShort: limits && worth(limits.roomSell), longUsed: limits && worth(limits.usersLong), shortUsed: limits && worth(limits.usersShort),
    leverX100: lever?.x100 ?? null, leverWhy: lever?.why ?? null,
    openBps: fee !== undefined && spread !== undefined ? spread + fee : null, example: exampleOf(it, input, lever?.x100 ?? null),
    line, move: lever && line !== null ? moveToLine(lever.x100, line) : null, vault: input?.lpEquity ?? null, insurance: it.coreState?.buffer ?? null,
  };
}
/** which sides somebody can still open: null = not known */
export const sidesOpen = (a: Pick<Answers, "roomLong" | "roomShort">): "both" | "long" | "short" | "none" | null =>
  a.roomLong === null || a.roomShort === null ? null : a.roomLong >= FULL ? (a.roomShort >= FULL ? "both" : "long") : a.roomShort >= FULL ? "short" : "none";

export interface Example { /** put in, and what opening takes of it: quote atoms */ money: bigint; cost: bigint }
/** What it costs to put $100, or $10 where the market is too small for it, in at its highest leverage: on the dearer side, counted as the order box counts it at the market's own price. Null: neither order would be taken as it stands, or it is not known */
export function exampleOf(it: MarketItem, input: LimitsInput | null, x100: bigint | null): Example | null {
  for (const money of [100n * U, 10n * U]) { const cost = costOf(it, input, x100, money); if (cost !== null) return { money, cost }; }
  return null;
}
function costOf(it: MarketItem, input: LimitsInput | null, x100: bigint | null, money: bigint): bigint | null {
  const feeBps = it.margins?.tradeFeeBps; if (!input || x100 === null || feeBps === undefined || it.markPrice <= 0n) return null;
  const costs = [true, false].map((buys) => {
    const l: Lever = { limits: input, mark: it.markPrice, base: it.markPrice, capUsd: input.capUsd, held: 0n, buys, money, feeBps }, at = opening(l, qtyForLever(l, Number(x100) / 100, largestOpen(l)));
    // a side without the room for it ends below that leverage: its cost is not the one that is named
    return at && at.levX100 * 100n >= x100 * 97n ? at.cost : null;
  });
  return costs[0] === null || costs[1] === null ? null : costs[0]! > costs[1]! ? costs[0]! : costs[1]!;
}
