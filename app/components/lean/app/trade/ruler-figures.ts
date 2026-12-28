/**
 * What the ruler beside the chart says when the order box says nothing: the position that is there, and the words around the price. Pure. No figure is worked out here a second way: what one would
 * have is the seat's worth at another price (hooks/lean/addons/useLivePrice `seatWorth`, the sum the page uses for the price now), the liquidation is the program's (lib/engine/leg-health.ts).
 */
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { tokenUsd, type Per } from "@/lib/engine/per-token";
import { moneyText, percentText, priceText } from "../../kit/figures";
import { liqWords } from "../../addons/seat-ticket/figures";
import type { ShownOrder } from "../../addons/seat-ticket/shown";

interface Leg { side: "long" | "short"; size: bigint; notional: bigint; health?: { liqPrice: bigint | null; liquidatable: boolean; status?: string } | null }
export interface HeldSeat { account: { equity: bigint; positions: readonly Leg[] } }

/** a price per token as the chart has it, in the market's own unit: atoms of USDC. Null = not one */
export const atomsOf = (price: number, per: Per): bigint | null => { const n = per === null ? NaN : Math.round(price * Number(per) * 1e6); return Number.isSafeInteger(n) && n > 0 ? BigInt(n) : null; };

/** the position that is held, in the words of the order box: the same position reads the same with the box open or folded away. `entry`: atoms per market unit, null = not known. `mark`: the price on chain, as in tell.ts */
export function heldOrder(market: string, seat: HeldSeat | null | undefined, entry: bigint | null, per: Per, mark: bigint): ShownOrder | null {
  const pos = seat?.account.positions[0]; if (!seat || !pos || pos.size <= 0n || per === null) return null;
  const h = pos.health, at = (px: bigint) => { const price = tokenUsd(px, per); return { price, text: priceText(price) }; };
  return {
    market, side: pos.side, stage: "held", lever: null, entry: entry === null || entry <= 0n ? null : at(entry),
    liq: !h || h.status === "unknown" ? null : h.liqPrice !== null && h.liqPrice > 0n ? { price: tokenUsd(h.liqPrice, per), text: liqWords(h.liqPrice, mark, per) } : h.liquidatable ? null : "none",
    haveAt: (price) => { const px = atomsOf(price, per); return px === null ? null : seatWorth(seat.account, { px, state: "live" }); },
  };
}

/** the change of the day against the price that is shown. `change`: per cent, worked out by the record at the market's price on chain, `mark`; `shown` can be far from that one, after a jump most of all. Null = not known */
export function dayChange(change: number | null | undefined, shown: number | null, mark: number | null): number | null {
  if (change === null || change === undefined || !Number.isFinite(change) || !shown || !mark || !(shown > 0) || !(mark > 0)) return null;
  return ((1 + change / 100) * (shown / mark) - 1) * 100;
}

/** a liquidation nearer to nothing than to anything else: under a hundredth of the price */
export const nearZero = (liq: number, now: number | null): boolean => !!now && liq < now / 100;

/** what stands in a flag of the liquidation */
export function liqFlag(o: ShownOrder, now: number | null): { price: number; text: string; quiet?: boolean; /** how far it is from the price, signed per cent, with a decimal under ten: far away the flag stands at the end of the ruler, and only this says how far */ away?: string } | null {
  if (o.liq === null) return null;
  if (o.liq === "none") return { price: o.side === "short" ? Infinity : 0, text: "never", quiet: true };
  const none = nearZero(o.liq.price, now), raw = now ? (o.liq.price / now - 1) * 100 : 0, dp = Math.abs(raw) < 9.95 ? 1 : 0, pc = Number(raw.toFixed(dp));
  return { price: o.liq.price, text: none ? "near 0" : o.liq.text, ...(none || !pc || Math.abs(pc) > 999 ? {} : { away: percentText(pc, { signed: true, dp }).replace("-", "−") }) };
}
/** what one would have at a price, written; past the liquidation nothing is: the position is not there any more */
export function haveText(o: ShownOrder, price: number): string | null {
  if (o.liq !== null && o.liq !== "none" && (o.side === "long" ? price <= o.liq.price : price >= o.liq.price)) return "";
  const v = o.haveAt?.(price) ?? null; return v === null ? null : moneyText(v, { whole: v >= 10_000_000_000n });
}
/** the ruler in one sentence */
export function rulerSay(o: ShownOrder | null, now: { price: number; text: string } | null, live: boolean): string {
  const away = (p: number) => (now && now.price > 0 ? `, ${percentText(Math.abs(p / now.price - 1) * 100, { dp: 0 })} ${p > now.price ? "above" : "below"}` : "");
  const first = !now ? "No price." : `${live ? "Price" : "No live price. Last price"} ${now.text}.`;
  if (!o || o.stage === "none") return first;
  const entry = o.entry ? ` ${o.stage === "held" ? "Your entry" : "You would get in at"} ${o.entry.text}.` : "", liq = o.liq === null ? "" : o.liq === "none" ? " Never liquidated." : ` Liquidated at ${o.liq.text}${away(o.liq.price)}.`;
  const v = now ? haveText(o, now.price) : null;
  return `${first}${entry}${liq}${v ? ` At this price you would have ${v}.` : ""}`;
}
/** ages in words short enough for the plate */
export const forText = (s: number): string => (s < 100 ? `${s} s` : s < 5_400 ? `${Math.round(s / 60)} min` : `${Math.round(s / 3_600)} h`);
/** the line under the price. `answered`: seconds since a price server last spoke; `same`: since the price last moved */
export function plateLine(o: { state: "live" | "wait" | "stopped" | "none"; stoppedFor: number; known: boolean; answered: number | null; same: number | null; change: number | null }): { text: string; old: boolean } {
  if (!o.known) return { text: "No price yet", old: true };
  if (o.state === "stopped") return { text: o.stoppedFor >= 5 ? `Not live, ${forText(o.stoppedFor)}` : "No live price", old: true };
  if (o.state === "live" && o.answered !== null && o.answered > 5) return { text: `${forText(o.answered)} old`, old: true };
  if (o.state === "live" && o.same !== null && o.same >= 40) return { text: `Same for ${forText(o.same)}`, old: false };
  return { text: /* not known: nothing is said, a dash with "24h" reads like a figure that failed */ o.change === null ? "" : `${percentText(o.change, { signed: true }).replace("-", "−")} 24h`, old: false };
}
