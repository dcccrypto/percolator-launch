/**
 * What a row of the indexer's trades counts for (`GET /lean/trades`: fills, liquidations, closes of an ended market). One rule for every sum of dollars and every count of trades.
 * A row may come without side, size or price. That means "not known" and never 0.
 */
export interface TradeRowLike { size?: unknown; price?: unknown; is_liquidation?: unknown; kind?: unknown }

/** the program closed it and nobody traded: a liquidation of an account that owed more than it had, or a position cleared in an ended market. Such a row has no price */
export const noTrade = (r: TradeRowLike): boolean => r.price == null && (r.is_liquidation === true || r.kind === "wind_down_close");

const num = (x: unknown): number => (typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN);
/** dollars of one trade; null = its size or price is not known */
export function usdOf(r: TradeRowLike): number | null {
  const size = Math.abs(num(r.size)) / 1e6, price = num(r.price);
  return Number.isFinite(size) && Number.isFinite(price) && price > 0 ? size * price : null;
}
export interface Traded { /** null = one of the trades cannot be counted */ usd: number | null; n: number }
/** one more row on top of a sum */
export const withRow = (sum: Traded | undefined, r: TradeRowLike): Traded => {
  const was = sum ?? { usd: 0, n: 0 };
  if (noTrade(r)) return was;
  const usd = usdOf(r);
  return { usd: was.usd === null || usd === null ? null : was.usd + usd, n: was.n + 1 };
};
export const tradedOf = (rows: readonly TradeRowLike[]): Traded => rows.reduce<Traded>((s, r) => withRow(s, r), { usd: 0, n: 0 });
