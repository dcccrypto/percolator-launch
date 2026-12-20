/**
 * The price a RiskController Buy / Sell is expected to fill at, and the limit sent with it. `previewOrder` predicts the fill price (spread + busy-market fee,
 * capped at Core's band); the order carries `limitPx` = the worse of that price and a stressed one (LP equity cut by STRESS_EQUITY_PCT, so the busy-market fee
 * is read at a smaller capacity) moved by LIMIT_TOLERANCE_BPS against the user. A fill worse than that is refused by the program (1027) instead of signed.
 *
 * An order that OPENS never goes out without a limit: `tradeGate` turns every case that has no quote (no preview input, a preview that refuses, a wallet
 * position that could not be read) into a plain reason that disables Buy / Sell. Only a order that is sure to reduce goes without a limit.
 */
import { previewOrder, type LimitsInput } from "./limits";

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
 * What Buy / Sell may do for this order. `walletUnknown` = the wallet has a trading account but its position could not be read (a reduction must not be
 * classed as an open on a guess). An opening order needs a quote: without one it is blocked with a plain line, never sent unprotected.
 */
export function tradeGate(input: LimitsInput | null | undefined, buys: boolean, qty: bigint | null | undefined, walletUnknown = false, closeOn = false): TradeGate {
  if (!qty || qty <= 0n) return { quote: null, block: null }; // the size box says what is wrong; the buttons are off anyway
  if (walletUnknown) return { quote: null, block: NO_POSITION_READ_LINE };
  if (!input) return { quote: null, block: noPricesLine(closeOn) };
  const held = input.taker?.signed ?? 0n;
  const q = quoteFor(input, buys, qty);
  if (q) return { quote: q, block: null };
  if (!opensPosition(held, buys, qty)) return { quote: null, block: null }; // a reduction: never blocked by price
  const v = previewOrder(input, { buys, qty, equity: 10n ** 30n });
  return { quote: null, block: v.ok ? noPricesLine(closeOn) : `This order would be refused right now: ${v.reason}. Try a smaller size or wait for the next update.` };
}
