import type { Side } from "@/lib/engine/types";
import { DEFAULT_OPEN_SLIPPAGE_BPS, openLimitPrice, sizeForNotional } from "@/lib/engine/flows";
import { formatUnits } from "@/lib/engine/units";

/**
 * What "Open" will ask the wallet to sign, before it is clicked (audit M-3): the size in the base asset, the price it is read at, and the worst price the order accepts.
 * Same constants and formulas as the flow (sizeForNotional, openLimitPrice, DEFAULT_OPEN_SLIPPAGE_BPS), so the text cannot drift from the transaction.
 * Large orders are filled in several steps (the matcher clamps each fill); the limit is fixed by the first one.
 */
export function OpenPreview({ symbol, side, notional, mark, quoteDecimals = 6 }: { symbol: string; side: Side; notional: bigint; mark: bigint; quoteDecimals?: number }) {
  const size = sizeForNotional(notional, mark);
  if (size <= 0n) return <p data-testid="lean-open-preview" className="mt-2 text-[12px] text-[var(--text-muted)]">This amount is too small to open a position at the current price.</p>;
  const limit = openLimitPrice(mark, side);
  // two decimals hide the limit of a cheap asset (price and limit both "$0.01"): show more digits below one quote unit
  const digits = mark < 10n ** BigInt(quoteDecimals) ? Math.min(quoteDecimals, 6) : 2;
  const usd = (v: bigint) => formatUnits(v, quoteDecimals, digits);
  return (
    <p data-testid="lean-open-preview" className="mt-2 text-[12px] text-[var(--text-muted)]">
      You will {side === "long" ? "buy" : "sell"} about <span data-testid="lean-preview-size">{formatUnits(size, 6, 6)} {symbol}</span> (${usd(notional)}) at the current price ${usd(mark)}.
      {" "}The order accepts a price {side === "long" ? "up to" : "down to"} <span data-testid="lean-preview-limit">${usd(limit)}</span> ({Number(DEFAULT_OPEN_SLIPPAGE_BPS) / 100}% from the price at the first fill); if the market moves past it the rest is not filled.
      {" "}A large order fills in several steps, each one a wallet approval.
    </p>
  );
}
