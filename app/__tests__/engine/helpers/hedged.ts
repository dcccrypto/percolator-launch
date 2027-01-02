/**
 * Toly #265 / boring_101 shape in the rewritten Core's layouts: IM 5%, MM 2.5%, two markets at $100, one account long 2 MB and short 2 ME
 * with $25 ($15 free, $5 locked for each position).
 */
import { K_SCALE, K_ZERO, parseMarket, parsePortfolio, type Market, type Portfolio } from "@percolator/lean";
import type { HealthInput } from "@/lib/engine/leg-health";
import { key, marketBytes, portfolioBytes, type LegSpec, type MarketSpec } from "./rewrite-chain";

export const E6 = 1_000_000n;
export const MB = key("MB"), ME = key("ME");
/** a market at `price`: the price counters have moved with it from $100 (no funding), so a long loses what a short wins */
export const market = (id: bigint, price = 100n * E6, over: Partial<MarketSpec> = {}): Market => {
  const d = (price - 100n * E6) * K_SCALE;
  // nothing in the pool to pay winners with, and more owed than it holds: a gain stays unpaid on the position
  return parseMarket(marketBytes({ marketId: id, mark: price, imBps: 500n, mmBps: 250n, kLong: K_ZERO + d, kShort: K_ZERO - d, totalPosPnl: 100n * E6, ...over }));
};
export const legSpec = (m: "MB" | "ME", over: Partial<LegSpec> = {}): LegSpec => ({ market: m === "MB" ? MB : ME, marketId: m === "MB" ? 1n : 2n, side: m === "MB" ? 1 : 2, rawBasis: 2n * E6, mm: 5n * E6, im: 10n * E6, ...over });
export const account = (capital: bigint, legs: LegSpec[]): Portfolio => parsePortfolio(portfolioBytes({ owner: key("hedger"), capital, legs }));
export const state = (o: { capital?: bigint; legs?: LegSpec[]; mb?: Market; me?: Market; slot?: bigint } = {}): HealthInput => ({
  slot: o.slot ?? 1_001n,
  portfolio: account(o.capital ?? 15n * E6, o.legs ?? [legSpec("MB"), legSpec("ME")]),
  markets: new Map([[MB.toBase58(), o.mb ?? market(1n)], [ME.toBase58(), o.me ?? market(2n)]]),
});
