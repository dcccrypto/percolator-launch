/**
 * The price a RiskController Buy / Sell is expected to fill at, and the limit sent with it. `previewOrder` predicts the fill price (spread + busy-market fee,
 * capped at Core's band); the order carries `limitPx` = the worse of that price and a stressed one (LP equity cut by STRESS_EQUITY_PCT, so the busy-market fee
 * is read at a smaller capacity) moved by LIMIT_TOLERANCE_BPS against the user. A fill worse than that is refused by the program (1027) instead of signed.
 *
 * An order that OPENS never goes out without a limit: `tradeGate` turns every case that has no quote (no preview input, a preview that refuses, a wallet
 * position that could not be read) into a plain reason that disables Buy / Sell. Only a order that is sure to reduce goes without a limit.
 */
import { previewOrder, maxOrderQty, type LimitsInput } from "./limits";
import { formatUnits, parseUnits } from "../../units";

export const LIMIT_TOLERANCE_BPS = 100n;
/**
 * The program reads the LP's equity as `freshEquity`, the app as capital + locked margin, so near the kink the program's capacity (and with it its
 * utilisation fee) can differ. The limit is therefore also priced with the LP's equity cut by this share; the shown price stays the plain one.
 */
export const STRESS_EQUITY_PCT = 90n;
const BPS = 10_000n;

export interface RcQuote { px: bigint; limitPx: bigint }
export type TradeGate = { quote: RcQuote | null; block: string | null };

const babs = (x: bigint) => (x < 0n ? -x : x);
/** does an order of `qty` (buy / sell) open or grow a position, given the wallet's signed size? (a flat wallet, the same side, or a flip: yes) */
export function opensPosition(held: bigint, buys: boolean, qty: bigint): boolean {
  const after = held + (buys ? qty : -qty);
  if (after === 0n) return false;
  return held === 0n || (held > 0n) !== (after > 0n) || babs(after) > babs(held);
}

const quoteOf = (input: LimitsInput, buys: boolean, qty: bigint): { px: bigint; kind: "open" | "exit" } | "refused" => {
  // equity: the margin check is the chain's (and shown separately); here only the price is wanted
  const v = previewOrder(input, { buys, qty, equity: 10n ** 30n });
  return v.ok ? { px: v.execPrice, kind: v.kind } : "refused";
};

/** null when the order is not predicted to open (refused, or a reduction): no limit, nothing to show */
export function quoteFor(input: LimitsInput | null | undefined, buys: boolean, qty: bigint | null | undefined): RcQuote | null {
  if (!input || !qty || qty <= 0n) return null;
  const q = quoteOf(input, buys, qty);
  if (q === "refused" || q.kind !== "open") return null;
  const px = q.px;
  // the limit is set from the worse of the plain and the stressed price
  const st = quoteOf({ ...input, lpEquity: (input.lpEquity * STRESS_EQUITY_PCT) / 100n }, buys, qty);
  const basis = st !== "refused" && st.kind === "open" ? (buys ? (st.px > px ? st.px : px) : (st.px < px ? st.px : px)) : px;
  const limitPx = buys ? (basis * (BPS + LIMIT_TOLERANCE_BPS) + BPS - 1n) / BPS : (basis * (BPS - LIMIT_TOLERANCE_BPS)) / BPS;
  return limitPx > 0n ? { px, limitPx } : null;
}

export const NO_PRICES_LINE = "The prices on this market could not be read just now, so Buy, Sell and Close are off until they load. This page refreshes on its own: wait a few seconds.";
/** the same line for a market where the wallet's position is known (Close position stays on) */
export const NO_PRICES_LINE_CLOSE_ON = "The prices on this market could not be read just now, so Buy and Sell are off until they load. Close position still works. This page refreshes on its own: wait a few seconds.";
export const noPricesLine = (closeOn: boolean) => (closeOn ? NO_PRICES_LINE_CLOSE_ON : NO_PRICES_LINE);
export const NO_POSITION_READ_LINE = "Your position on this market could not be read just now, so Buy, Sell and Close are off until it loads. This page refreshes on its own: wait a few seconds.";
/**
 * The market's FeedRelay is halted (cfg byte 7, set by the guardian): no price update lands, so Core keeps the last mark and would still accept opens at it until
 * the oracle ages past maxStaleness. The app refuses opens and size increases at once; reducing and closing are never blocked.
 */
export const HALTED_LINE = "This market's price feed is halted, so new positions and size increases are off. Reducing or closing your position still works.";

/**
 * What Buy / Sell may do for this order. `walletUnknown` = the wallet has a trading account but its position could not be read (a reduction must not be
 * classed as an open on a guess). An opening order needs a quote: without one it is blocked with a plain line, never sent unprotected. `halted` (the market's
 * FeedRelay halt bit) blocks every order that opens or grows a position; a reduction is never blocked by it. `openBlock` is another reason with the same
 * effect (a user market whose mark is far from its feed: user-price.ts), said in its own words.
 */
export function tradeGate(input: LimitsInput | null | undefined, buys: boolean, qty: bigint | null | undefined, walletUnknown = false, closeOn = false, halted = false, openBlock: string | null = null): TradeGate {
  if (!qty || qty <= 0n) return { quote: null, block: null }; // the size box says what is wrong; the buttons are off anyway
  if (walletUnknown) return { quote: null, block: NO_POSITION_READ_LINE };
  if (!input) return { quote: null, block: noPricesLine(closeOn) };
  const held = input.taker?.signed ?? 0n;
  if (openBlock && opensPosition(held, buys, qty)) return { quote: null, block: openBlock };
  if (halted && opensPosition(held, buys, qty)) return { quote: null, block: HALTED_LINE };
  const q = quoteFor(input, buys, qty);
  if (q) return { quote: q, block: null };
  if (!opensPosition(held, buys, qty)) return { quote: null, block: null }; // a reduction: never blocked by price
  const v = previewOrder(input, { buys, qty, equity: 10n ** 30n });
  if (v.ok) return { quote: null, block: noPricesLine(closeOn) };
  // a size that is above what this side can take: waiting does not fix it, a smaller size does (say how small)
  const max = maxOrderQty(input, { buys, equity: BIG_EQUITY });
  if (max > 0n && qty > max) return { quote: null, block: `This order is too large: max about ${formatUnits(max, 6, 6)} right now. Try a smaller size.` };
  // no room at all on this side: a smaller size cannot help, waiting (open interest can drop) can
  if (max === 0n && v.code === 1024) return { quote: null, block: `No room on this side right now: ${v.reason}. A smaller size will not help; try again after the next update.` };
  return { quote: null, block: `This order would be refused right now: ${v.reason}. Try a smaller size or wait for the next update.` };
}

/**
 * The equity an OPENING order on this market can use: the account's equity, but no more than its settled collateral (`settled` = capital + locked margin:
 * the program does not count a gain that is not paid out yet), less the initial margin already held by its positions in OTHER markets.
 * `maxOrderQty` / `previewOrder` model a single-leg account ("no other margin in use"), so with a position elsewhere the app's max was too high and
 * its 10-90% buttons and start size produced orders the program refused (1025, "above the market's current leverage limit"). A wallet that already
 * holds a position in this market keeps the full equity (its own leg's margin is not separable here: no change from before). Never below 0, never above `equity`.
 */
export function equityForOpening(equity: bigint, settled: bigint | null, otherMarginIm: bigint, holdsHere: boolean): bigint {
  if (holdsHere) return equity;
  const base = settled !== null && settled < equity ? settled : equity;
  if (otherMarginIm <= 0n) return base;
  return base > otherMarginIm ? base - otherMarginIm : 0n;
}

const BIG_EQUITY = 10n ** 30n;
/** the size box's fallback when the market's room is not known (POS_SCALE text) */
export const FALLBACK_ORDER_SIZE = "0.01";
/**
 * The start size of the order box for a wallet with collateral: the market-room default of `defaultOrderSize` when it fits, else about half of `max`
 * (the most this wallet's collateral is predicted to open, `maxOrderQty`) rounded down to 2 significant digits, never above `max` and never above the default.
 * Without it a wallet with $200 started on a 31 SOL ($1,800) order that the program refuses ("above the market's current leverage limit", 1025).
 * `max` unknown or 0 (no collateral, no room): the default unchanged. A start value only: a typed size is never changed and nothing is disabled.
 */
export function fitDefaultToWallet(def: string, max: bigint | null | undefined): string {
  if (max == null || max <= 0n) return def;
  const d = parseUnits(def, 6);
  if (d === null || d <= max) return def;
  let t = max / 2n;
  if (t === 0n) t = max;
  const digits = t.toString().length;
  if (digits > 2) { const unit = 10n ** BigInt(digits - 2); t = (t / unit) * unit; }
  return formatUnits(t, 6, 6);
}

/**
 * The size the order box starts with: about 10 % of the most a flat wallet could open on the tighter side right now, rounded down to 2 significant
 * digits (so it does not jitter with every poll). Unknown or full room: a small fixed size.
 */
export function defaultOrderSize(input: LimitsInput | null | undefined): string {
  if (!input) return FALLBACK_ORDER_SIZE;
  let max: bigint;
  try { max = maxOrderQty(input, { buys: true, equity: BIG_EQUITY }); const s = maxOrderQty(input, { buys: false, equity: BIG_EQUITY }); if (s < max) max = s; } catch { return FALLBACK_ORDER_SIZE; }
  if (max <= 0n) return FALLBACK_ORDER_SIZE;
  let t = max / 10n;
  if (t === 0n) t = max;
  const digits = t.toString().length;
  if (digits > 2) { const unit = 10n ** BigInt(digits - 2); t = (t / unit) * unit; }
  return formatUnits(t, 6, 6);
}
