/**
 * A market may count in 1,000 or 1,000,000 tokens (a cheap token needs that for price precision). The chain, the servers and every signed number stay in market units; what a person reads
 * or types is per token. Every conversion between the two is here, in whole numbers, so that what is shown equals what is signed.
 */
import { formatUnits } from "./units";
import { formatMarkPrice } from "../format";

/** tokens in one unit of the market: 1, 1,000 or 1,000,000 (PushFeed unit exponent -6, -9, -12) */
export const tokensPer = (it: { unitExp?: number } | null | undefined): bigint => (it?.unitExp === -9 ? 1_000n : it?.unitExp === -12 ? 1_000_000n : 1n);

/** the token's own ticker: the unit's "1000" / "1M" in front is taken off again (the inverse of user-policy `displaySymbol`) */
export const tickerOf = (displaySymbol: string, unitExp: number): string => {
  const front = unitExp === -9 ? "1000" : unitExp === -12 ? "1M" : "";
  return front && displaySymbol.startsWith(front) && displaySymbol.length > front.length ? displaySymbol.slice(front.length) : displaySymbol;
};

/** one token's price in dollars, for showing only. `px` = quote atoms per market unit */
export const tokenUsd = (px: bigint, per: bigint): number => Number(px) / 1e6 / Number(per);
/** the price that moves on the page: one digit more than elsewhere under a dollar, or a quiet token looks frozen, and always as many, or the figure jumps about */
export function livePxText(px: bigint, per: bigint): string {
  const v = tokenUsd(px, per);
  if (!(v > 0)) return formatMarkPrice(null, "–");
  if (v >= 1) { const n = v >= 1_000 ? 2 : 4; return `$${v.toLocaleString(undefined, { minimumFractionDigits: n, maximumFractionDigits: n })}`; }
  return `$${v.toLocaleString(undefined, { maximumSignificantDigits: 5, ...(px >= 10_000n ? { minimumSignificantDigits: 5 } : {}) })}`;
}
export const tokenPxText = (px: bigint | null | undefined, per: bigint, fallback = "–"): string => formatMarkPrice(px == null ? null : tokenUsd(px, per), fallback);

/**
 * A price limit as one token's price, never stricter than what is signed: a buy's "at most" is rounded up and a sell's "at least" down, at the digits formatMarkPrice shows
 * (4 significant ones under $1, 4 decimals under $1,000, else 2).
 */
export function tokenLimitText(px: bigint, buys: boolean, per: bigint): string {
  if (px <= 0n) return tokenPxText(px, per);
  const dollar = 1_000_000n * per;
  const step = px < dollar ? 10n ** BigInt(Math.max(0, String(px).length - 4)) : px < 1_000n * dollar ? per * 100n : per * 10_000n;
  return tokenPxText(buys ? ((px + step - 1n) / step) * step : (px / step) * step, per);
}

/** a size in tokens (6 decimals) out of a size in market units (6 decimals) */
export const tokenQty = (q: bigint, per: bigint): bigint => q * per;
/** the market units a typed number of tokens is signed as: rounded down, never more than was typed */
export const toUnits = (tokens: bigint, per: bigint): bigint => tokens / per;

/** a size for reading: "1,250,000" tokens. Not for an input box (no separators are read back) */
export function tokenQtyText(q: bigint | null | undefined, per: bigint, dp = 4): string {
  if (q == null) return "–";
  const t = tokenQty(q < 0n ? -q : q, per), [whole, part] = formatUnits(t, 6, t >= 1_000_000_000n ? 2 : t < 1_000_000n && dp < 6 ? 6 : dp).split(".");
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${part ? `.${part}` : ""}`;
}
