import { MAX_PRICE_E6 } from "@/lib/oraclePrice";
import { slotMs } from "./engine/slot-time";

/**
 * Normalize token decimals received across typed and untyped data boundaries.
 * Invalid values use the existing whole-unit fallback rather than reaching
 * BigInt exponentiation or String.padStart with an unsafe argument.
 */
export function normalizeTokenDecimals(decimals: number): number {
  if (!Number.isFinite(decimals)) return 0;
  return Math.max(0, Math.trunc(decimals));
}

/**
 * Format a raw token amount (in smallest units) into a human-readable decimal string.
 * 
 * @param raw - The token amount in smallest units (e.g., lamports for SOL). Can be null/undefined.
 * @param decimals - Number of decimal places the token uses (default: 6 for most SPL tokens)
 * @param maxDisplayDecimals - Optional limit on displayed decimal places (truncates the fractional part)
 * @returns Human-readable formatted string, e.g. "100.5" or "0" if input is null/undefined
 * 
 * @example
 * // SOL with 9 decimals
 * formatTokenAmount(1500000000n, 9) // → "1.5"
 * formatTokenAmount(100000n, 6) // → "0.1"
 * formatTokenAmount(null, 6) // → "0"
 * formatTokenAmount(1500000n, 6, 2) // → "1.5" (truncated to 2 decimals)
 */
export function formatTokenAmount(
  raw: bigint | null | undefined,
  decimals: number = 6,
  maxDisplayDecimals?: number,
): string {
  if (raw == null) return "0";
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const safeDecimals = normalizeTokenDecimals(decimals);
  const divisor = 10n ** BigInt(safeDecimals);
  const whole = abs / divisor;
  const frac = abs % divisor;
  let fracStr = frac.toString().padStart(safeDecimals, "0").replace(/0+$/, "");

  // Optionally truncate to maxDisplayDecimals (rounds down)
  if (maxDisplayDecimals != null && fracStr.length > maxDisplayDecimals) {
    fracStr = fracStr.slice(0, maxDisplayDecimals).replace(/0+$/, "");
  }

  const formatted = fracStr ? `${whole.toString()}.${fracStr}` : whole.toString();
  return negative ? `-${formatted}` : formatted;
}


/**
 * Format a basis points value (1/100th of a percent) into a percentage string.
 * 
 * @param bps - Basis points value. Can be bigint or number.
 * @returns Percentage string with 2 decimal places (e.g. "0.50%" for 50 basis points)
 * 
 * @example
 * formatBps(50n) // → "0.50%"
 * formatBps(100) // → "1.00%"
 * formatBps(10000n) // → "100.00%"
 */
export function formatBps(bps: bigint | number): string {
  const n = typeof bps === "bigint" ? Number(bps) : bps;
  return `${(n / 100).toFixed(2)}%`;
}

/**
 * Sentinel returned by computeLiqPrice when a short position is over-collateralised
 * (maintenanceMarginBps >= 100%). Signals "this position cannot be liquidated."
 * Using max u64 as the sentinel matches the on-chain convention.
 */
export const LIQ_PRICE_UNLIQUIDATABLE = 18446744073709551615n; // max u64

/**
 * Format a price in E6 format (price * 10^6) into USD notation with validation.
 * 
 * Handles edge cases:
 * - Returns "$—" (dash) for absurd values (>1e15), negative values, or zero (oracle unavailable)
 * - Returns "$0.00" only when price is null/undefined
 * - Uses max 6 decimal places for small amounts, min 2 for standard amounts
 * 
 * @param priceE6 - Price with 6 decimal places, or null/undefined
 * @returns Formatted USD string (e.g. "$1.50") or "$—" if invalid/unavailable
 * 
 * @example
 * formatUsd(1500000n) // → "$1.50"
 * formatUsd(0n) // → "$—" (oracle unavailable)
 * formatUsd(null) // → "$0.00" (unknown price)
 * formatUsd(-1000000n) // → "$—" (invalid negative)
 */
export function formatUsd(priceE6: bigint | null | undefined): string {
  if (priceE6 == null) return "$0.00";
  // Defense-in-depth: reject absurd values above the on-chain price cap
  // (MAX_PRICE_E6 = $1M in E6). These formatters are price-scale only, so a value
  // above it is garbage (e.g. an uninitialized/dust liquidation price).
  if (priceE6 > MAX_PRICE_E6) return "$—";
  if (priceE6 < 0n) return "$—";
  // PERC-297: 0 price means oracle data unavailable — show dash instead of "$0.00"
  if (priceE6 === 0n) return "$—";
  const val = Number(priceE6) / 1_000_000;
  return `$${val.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}

/**
 * Mark − index spread in USD, signed: "+$0.06", "−$0.06", or "$0.00" when they match.
 * Not formatUsd on its own: that reads 0 as "no price" ("$—"), so an exact match rendered "+$—".
 */
export function formatSpreadUsd(spreadE6: bigint): string {
  if (spreadE6 === 0n) return "$0.00";
  const abs = spreadE6 < 0n ? -spreadE6 : spreadE6;
  return `${spreadE6 > 0n ? "+" : "−"}${formatUsd(abs)}`;
}

/**
 * A dollar AMOUNT (a PnL, not a price) with its own sign: two decimals, except under a cent.
 *
 * `toFixed(2)` turned every sub-cent amount into "$0.00": on a $0.0047 token a position can be a
 * few tenths of a cent up or down and still be moving, but the dock's USD line read "$0.00" and
 * never changed. Under a cent this shows 2 significant digits ("$0.0034"), and under $0.0001 a
 * "<$0.0001" floor. Only an exact zero reads "$0.00". The sign is passed in (from the bigint PnL,
 * not the float) so a tiny negative keeps its "-".
 */
export function formatUsdAmount(absUsd: number, sign: "+" | "-" | "" = ""): string {
  const v = Math.abs(absUsd);
  if (!Number.isFinite(v)) return "—";
  if (v === 0) return "$0.00";
  if (v >= 0.01) return `${sign}$${v.toFixed(2)}`;
  if (v < 0.0001) return `${sign}<$0.0001`;
  return `${sign}$${v.toPrecision(2)}`;
}

export function formatUsdPriceE6(priceE6: bigint | null | undefined, fallback = "—"): string {
  if (priceE6 == null || priceE6 <= 0n || priceE6 > MAX_PRICE_E6) return fallback;
  const val = Number(priceE6) / 1_000_000;
  return `$${val.toLocaleString(undefined, { minimumFractionDigits: 6, maximumFractionDigits: 6 })}`;
}

/**
 * Convert a plain decimal number (e.g. a USD price) into Percolator's on-chain
 * E6 fixed-point bigint representation. Use this instead of inlining
 * `BigInt(Math.round(x * 1_000_000))` in components.
 */
export function toE6(value: number): bigint {
  return BigInt(Math.round(value * 1_000_000));
}

/**
 * Format a USD float while preserving Percolator's E6 price precision.
 * Use this for API/WebSocket prices that are already in USD units.
 */
export function formatUsdFromNumber(priceUsd: number | null | undefined, fallback = "—"): string {
  if (priceUsd == null || !Number.isFinite(priceUsd)) return fallback;
  return formatUsdPriceE6(toE6(priceUsd), fallback);
}

/**
 * Format a mark/header price with magnitude-aware precision, the way perp DEXs
 * display the big ticker price. Avoids a fixed 6-decimal cutoff that reads as
 * "$81.166378":
 *   - ≥ 1000  → 2 decimals              ("$1,234.56")
 *   - ≥ 1     → up to 4 decimals, min 2  ("$81.17")
 *   - < 1     → ~4 significant figures    ("$0.00000401")
 *
 * @param priceUsd - Price already in USD units, or null/undefined
 * @param fallback - String returned for null/non-finite/non-positive input
 */
export function formatMarkPrice(priceUsd: number | null | undefined, fallback = "—"): string {
  if (priceUsd == null || !Number.isFinite(priceUsd) || priceUsd <= 0) return fallback;
  let body: string;
  if (priceUsd >= 1000) {
    body = priceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } else if (priceUsd >= 1) {
    body = priceUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  } else {
    // Sub-dollar: keep significant figures so small-cap prices stay legible.
    body = priceUsd.toLocaleString(undefined, { maximumSignificantDigits: 4 });
  }
  return `$${body}`;
}

/**
 * The price limit of an order (6 decimals), in the digits of formatMarkPrice but never stricter than what was signed: a buy's limit is rounded up, a sell's down.
 */
export function limitPriceText(atoms: bigint, buys: boolean): string {
  const v = Number(atoms) / 1e6, text = formatMarkPrice(v), shown = Number(text.replace(/[^0-9.]/g, "")), step = 10 ** -(text.split(".")[1]?.length ?? 0);
  if (!(buys ? shown < v : shown > v)) return text;
  return formatMarkPrice(buys ? shown + step : shown - step, text);
}

/**
 * Derive a lightweight-charts `priceFormat: { type: 'price', precision, minMove }`
 * pair from a reference price, mirroring formatMarkPrice's magnitude bands.
 *
 * lightweight-charts defaults every series to `precision: 2, minMove: 0.01`
 * when no priceFormat is supplied. That's fine for SOL/TRUMP-sized prices but
 * rounds anything under a cent (e.g. BURNIE @ $0.002573) to "0.00" on BOTH
 * the Y-axis ticks and any `createPriceLine` label (Mark/Liq/Entry) — those
 * price lines have no formatter of their own; they always render through the
 * series' priceFormat. Passing an adaptive precision/minMove here (computed
 * from the market's current price) is the fix for both at once.
 *
 *   - >= 1      → 2dp  (0.01)        e.g. "78.42" / "1.60"   — matches formatMarkPrice's whole-dollar band
 *   - >= 0.01   → 4dp  (0.0001)      e.g. "0.4231"
 *   - >= 0.0001 → 6dp  (0.000001)    e.g. "0.002573"          — BURNIE / Percolator land here
 *   - >  0      → 8dp  (0.00000001) e.g. "0.00003182"
 *   - unknown/zero → 2dp fallback (same as the library default)
 *
 * @param referencePrice - A representative price for the market (e.g. last
 *   candle close or live snapshot price), used only to pick a magnitude band.
 */
export function chartPricePrecision(
  referencePrice: number | null | undefined,
): { precision: number; minMove: number } {
  const abs = referencePrice != null && Number.isFinite(referencePrice) ? Math.abs(referencePrice) : 0;
  if (abs <= 0) return { precision: 2, minMove: 0.01 };
  if (abs >= 1) return { precision: 2, minMove: 0.01 };
  if (abs >= 0.01) return { precision: 4, minMove: 0.0001 };
  if (abs >= 0.0001) return { precision: 6, minMove: 0.000001 };
  return { precision: 8, minMove: 0.00000001 };
}

/**
 * Format a liquidation price in e6 format.
 * Returns "∞" when the position is unliquidatable (liqPrice === max u64),
 * "-" when zero/null, otherwise delegates to formatUsd.
 */
export function formatLiqPrice(
  liqPriceE6: bigint | null | undefined,
  opts?: {
    /** Pass true when an open position with a resolved entry produced this
     *  value. computeLiqPrice clamps a LONG's liq price to 0n when it falls
     *  at/below $0 — the position holds more collateral than its notional
     *  and cannot be liquidated by price. That's the same semantics as the
     *  short-side u64::MAX sentinel, so with hasPosition it renders "∞"
     *  instead of being conflated with "no data" ("N/A"). */
    hasPosition?: boolean;
  },
): string {
  if (liqPriceE6 == null) return "N/A";
  // 0n = no liq price (no position / entry unresolved) — unless hasPosition
  // says this is the long-side unliquidatable clamp (see opts doc).
  if (liqPriceE6 <= 0n) return opts?.hasPosition ? "∞" : "N/A";
  // Sentinel = max u64: position is so overcollateralized it cannot be liquidated.
  if (liqPriceE6 >= LIQ_PRICE_UNLIQUIDATABLE) return "∞";
  return formatUsd(liqPriceE6);
}

/**
 * Abbreviate a long address (e.g., Solana public key) to first and last N characters.
 * Useful for display in UI tables and labels where horizontal space is limited.
 * 
 * @param address - Full address string
 * @param chars - Number of leading/trailing characters to keep (default: 4)
 * @returns Abbreviated address in format "1234...5678"
 * 
 * @example
 * shortenAddress("So11111111111111111111111111111111111111112") // → "So11...1112"
 * shortenAddress("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 3) // → "EPj...Dt1v"
 */
export function shortenAddress(address: string, chars: number = 4): string {
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

/**
 * Format a token amount compactly for dashboard/stats display.
 * ≥ 1 000 000 → "2.0M", ≥ 1 000 → "1.5K", otherwise comma-separated.
 * Falls back to formatTokenAmount for sub-1 values.
 */
export function formatCompactTokenAmount(
  raw: bigint | null | undefined,
  decimals: number = 6,
): string {
  // null/undefined → unknown; known zero → "0.00" (never bare "0" per design rule #865)
  if (raw == null) return "—";
  if (raw <= 0n) return "0.00";
  const safeDecimals = normalizeTokenDecimals(decimals);
  const divisor = 10n ** BigInt(safeDecimals);
  const num = Number(raw) / Number(divisor);
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`;
  if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
  if (num >= 1) return num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // Sub-1 amounts: use full precision
  return formatTokenAmount(raw, safeDecimals);
}

/**
 * Format a stat panel value with strict zero/null rules (#865):
 * - null/undefined           → "—"   (unknown/unavailable)
 * - known zero (currency)    → "$0.00"
 * - known zero (percent)     → "0.00%"
 * - known zero (number)      → "0.00"
 * - positive value           → compact formatted with unit
 */
export function formatStatValue(
  value: bigint | number | null | undefined,
  type: 'currency' | 'percent' | 'number' = 'number',
  decimals: number = 6,
): string {
  if (value == null) return "—";
  const n = typeof value === 'bigint'
    ? Number(value) / Math.pow(10, decimals)
    : value;
  if (isNaN(n)) return "—";
  if (type === 'currency') {
    if (n <= 0) return "$0.00";
    if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
    if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
    if (n >= 1) return `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    return `$${n.toFixed(4)}`;
  }
  if (type === 'percent') {
    return `${n <= 0 ? "0" : n.toFixed(2)}%`;
  }
  // 'number'
  if (n <= 0) return "0.00";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  if (n >= 1) return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return n.toFixed(4);
}

/**
 * Calculate time elapsed between two Solana slots and format as human-readable duration.
 * Assumes 2.5 slots/second (0.4s average block time), matching formatFundingRate's assumption.
 *
 * @param currentSlot - Current blockchain slot number (or null/undefined)
 * @param targetSlot - Reference slot number (or null/undefined)
 * @returns Human-readable duration (e.g. "30s", "5.2m", "2.1h") or "—" if inputs invalid
 *
 * @example
 * formatSlotAge(1000n, 990n) // → "4s" (10 slots at 0.4 s, until the chain has told its own)
 * formatSlotAge(1000n, 750n) // → "1.7m" (250 slots at 0.4 s)
 * formatSlotAge(null, 500n) // → "—"
 */
export function formatSlotAge(currentSlot: bigint | null | undefined, targetSlot: bigint | null | undefined): string {
  if (currentSlot == null || targetSlot == null) return "—";
  const diff = currentSlot - targetSlot;
  if (diff <= 0n) return "0s";
  const seconds = (Number(diff) * slotMs()) / 1000;
  if (seconds < 60) return `${seconds.toFixed(0)}s`;
  if (seconds < 3600) return `${(seconds / 60).toFixed(1)}m`;
  return `${(seconds / 3600).toFixed(1)}h`;
}


/**
 * Format a profit/loss amount with signed indicator and full fractional precision.
 * Returns +/- prefixed value suitable for portfolio/position displays.
 * 
 * @param raw - PnL value in smallest units (positive for gains, negative for losses), or null/undefined
 * @param decimals - Number of decimal places (default: 6)
 * @returns Formatted PnL string with +/- prefix (e.g. "+42.5" or "-10.25") or "0" if null/undefined
 * 
 * @example
 * formatPnL(4250000n, 6) // → "+42.5"
 * formatPnL(-100000000n, 6) // → "-100"
 * formatPnL(0n, 6) // → "0"
 * formatPnL(null, 6) // → "0"
 */
export function formatPnl(raw: bigint | null | undefined, decimals: number = 6): string {
  if (raw == null) return "0";
  const safeDecimals = normalizeTokenDecimals(decimals);
  const negative = raw < 0n;
  const abs = negative ? -raw : raw;
  const divisor = 10n ** BigInt(safeDecimals);
  const whole = abs / divisor;
  const frac = abs % divisor;
  const fracStr = frac.toString().padStart(safeDecimals, "0").replace(/0+$/, "");
  const num = fracStr ? `${whole.toString()}.${fracStr}` : whole.toString();
  if (negative) return `-${num}`;
  if (raw > 0n) return `+${num}`;
  return num;
}

/** Format margin percentage from bps */
export function formatMarginPct(marginBps: number): string {
  return `${(marginBps / 100).toFixed(1)}%`;
}

/** Format a number as a signed percentage string e.g. "+12.34%" or "-5.67%" */
export function formatPercent(value: number, decimals: number = 2): string {
  // Defense-in-depth: NaN/±Infinity (e.g. from a 0/0 ROE division upstream)
  // would otherwise render literally as "NaN%" / "Infinity%".
  if (!Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(decimals)}%`;
}

/** Format funding rate from per-slot bps to annualized % string. */
export function formatFundingRate(bpsPerSlot: bigint): string {
  const slotsPerYear = 2.5 * 60 * 60 * 24 * 365;
  const annualized = (Number(bpsPerSlot) * slotsPerYear) / 100; // bps/slot × slots/yr / 100 = %/yr
  const sign = annualized > 0 ? "+" : "";
  return `${sign}${annualized.toFixed(2)}%`;
}

/** UX WP-10 (audit §5.1): basis points are shown as a percentage ("30 bps" -> "0.30%"). */
export function bpsPct(bps: number | bigint, dp = 2): string {
  return `${(Number(bps) / 100).toFixed(dp)}%`;
}
