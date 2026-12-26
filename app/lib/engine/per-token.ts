/**
 * A market may count in 1,000 or 1,000,000 tokens (a cheap token needs that for price precision). The chain, the servers and every signed number stay in market units; what a person reads
 * or types is per token. Every conversion between the two is here, in whole numbers, so that what is shown equals what is signed.
 */
import { formatUnits } from "./units";
import { formatMarkPrice } from "../format";

/**
 * Tokens in one unit of the market: 1, 1,000 or 1,000,000 (PushFeed unit exponent -6, -9, -12). null = the unit could not be read: everything below then says a dash. A price, a size or
 * an entry in a guessed unit is wrong by a thousand, so no page works out a price of its own: it goes through these functions with what `tokensPer` says (guard: units-everywhere.test.ts).
 */
export type Per = bigint | null;
export const tokensPer = (it: { unitExp?: number | null } | null | undefined): Per => (it === null || it?.unitExp === null ? null : it?.unitExp === -9 ? 1_000n : it?.unitExp === -12 ? 1_000_000n : 1n);

/** the token's own ticker: the unit's "1000" / "1M" in front is taken off again (the inverse of user-policy `displaySymbol`) */
export const tickerOf = (displaySymbol: string, unitExp: number): string => {
  const front = unitExp === -9 ? "1000" : unitExp === -12 ? "1M" : "";
  return front && displaySymbol.startsWith(front) && displaySymbol.length > front.length ? displaySymbol.slice(front.length) : displaySymbol;
};

/** one token's price in dollars, for showing only. `px` = quote atoms per market unit */
export const tokenUsd = (px: bigint, per: Per): number => (per === null ? NaN : Number(px) / 1e6 / Number(per));

const SUB = "₀₁₂₃₄₅₆₇₈₉";
/** from four zeros after the point they are counted, as on every token chart: 0.00001951 is 0.0₄1951 */
export const countZeros = (text: string): string => text.replace(/(^|[^\d.,])0\.(0{4,})(?=[1-9])/, (_, front: string, zeros: string) => `${front}0.0${String(zeros.length).split("").map((d) => SUB[Number(d)]).join("")}`);
/** a token's price in dollars, as text. Under a dollar with the five digits of the moving price (livePxText), so that one price does not read differently beside it */
export const usdPxText = (v: number | null | undefined, fallback = "–"): string => countZeros(v != null && v > 0 && v < 1 ? `$${v.toLocaleString(undefined, { maximumSignificantDigits: 5 })}` : formatMarkPrice(v, fallback));
/** the same for a price that is a number already: an indexed fill, quote per market unit */
export const unitUsdText = (px: number | null | undefined, per: Per): string => (px == null || per === null ? "–" : usdPxText(px / Number(per)));
/** the price that moves on the page: one digit more than elsewhere under a dollar, or a quiet token looks frozen, and always as many, or the figure jumps about */
export function livePxText(px: bigint, per: Per): string {
  const v = tokenUsd(px, per);
  if (!(v > 0)) return formatMarkPrice(null, "–");
  if (v >= 1) { const n = v >= 1_000 ? 2 : 4; return `$${v.toLocaleString(undefined, { minimumFractionDigits: n, maximumFractionDigits: n })}`; }
  return countZeros(`$${v.toLocaleString(undefined, { maximumSignificantDigits: 5, ...(px >= 10_000n ? { minimumSignificantDigits: 5 } : {}) })}`);
}
export const tokenPxText = (px: bigint | null | undefined, per: Per, fallback = "–"): string => usdPxText(px == null ? null : tokenUsd(px, per), fallback);

/**
 * A price limit as one token's price, never stricter than what is signed: a buy's "at most" is rounded up and a sell's "at least" down, at the digits tokenPxText shows
 * (5 significant ones under $1, 4 decimals under $1,000, else 2).
 */
export function tokenLimitText(px: bigint, buys: boolean, per: Per): string {
  if (px <= 0n || per === null) return tokenPxText(px, per);
  const dollar = 1_000_000n * per;
  const step = px < dollar ? 10n ** BigInt(Math.max(0, String(px).length - 5)) : px < 1_000n * dollar ? per * 100n : per * 10_000n;
  return tokenPxText(buys ? ((px + step - 1n) / step) * step : (px / step) * step, per);
}

/** what an opening order says while the unit is not known: a size in tokens would be a guess. Closing goes by parts of the position and stays open */
export const NO_UNIT = "How many tokens one contract counts could not be read. Try again in a moment.";
/** a size in tokens (6 decimals) out of a size in market units (6 decimals) */
export const tokenQty = (q: bigint, per: bigint): bigint => q * per;
/** the market units a typed number of tokens is signed as: rounded down, never more than was typed */
export const toUnits = (tokens: bigint, per: Per): bigint | null => (per === null ? null : tokens / per);
/** a size in tokens for an input box: every digit, no separators; empty when the unit is not known */
export const tokenBoxText = (q: bigint, per: Per): string => (per === null ? "" : formatUnits(tokenQty(q, per), 6, 6));

/** a size of a fill for a sentence, six digits that count */
export const tokenFillText = (q: bigint, per: Per): string => (per === null ? "part" : (Number(tokenQty(q, per)) / 1e6).toLocaleString("en-US", { maximumSignificantDigits: 6 }));

/** a size for reading: "1,250,000" tokens. Not for an input box (no separators are read back) */
export function tokenQtyText(q: bigint | null | undefined, per: Per, dp = 4): string {
  if (q == null || per === null) return "–";
  const t = tokenQty(q < 0n ? -q : q, per), [whole, part] = formatUnits(t, 6, t >= 1_000_000_000n ? 2 : t < 1_000_000n && dp < 6 ? 6 : dp).split(".");
  return `${whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ",")}${part ? `.${part}` : ""}`;
}
