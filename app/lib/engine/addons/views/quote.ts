/**
 * The price a RiskController Buy / Sell is expected to fill at, and the limit sent with it. `previewOrder` predicts the fill price (spread + busy-market fee,
 * capped at Core's band); the order carries `limitPx` = that price moved by LIMIT_TOLERANCE_BPS against the user, so a fill that lands worse than what
 * the user was shown is refused by the program (1027) instead of signed. Only an order that OPENS gets a limit: a reduction is never blocked by price here.
 */
import { previewOrder, type LimitsInput } from "./limits";

export const LIMIT_TOLERANCE_BPS = 100n;
const BPS = 10_000n;

export interface RcQuote { px: bigint; limitPx: bigint }

/** null when the order is not predicted to open (refused, or a reduction): no limit, nothing to show */
export function quoteFor(input: LimitsInput | null | undefined, buys: boolean, qty: bigint | null | undefined): RcQuote | null {
  if (!input || !qty || qty <= 0n) return null;
  // equity: the margin check is the chain's (and shown separately); here only the price is wanted
  const v = previewOrder(input, { buys, qty, equity: 10n ** 30n });
  if (!v.ok || v.kind !== "open") return null;
  const px = v.execPrice;
  const limitPx = buys ? (px * (BPS + LIMIT_TOLERANCE_BPS) + BPS - 1n) / BPS : (px * (BPS - LIMIT_TOLERANCE_BPS)) / BPS;
  return limitPx > 0n ? { px, limitPx } : null;
}
