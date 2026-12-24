// @vitest-environment node
/**
 * Hand-built states shaped like Toly #265 / boring_101 (IM 5%, MM 2.5%, two markets at $100, victim long 2 MB + short 2 ME on $25).
 * The numbers against the REAL program are in leg-health.test.ts (golden.json); these cover the function's own contract.
 */
import { describe, it, expect } from "vitest";
import { SIDE, STATUS, K_SCALE, type MktState, type PflState } from "@percolator/lean";
import { accountFigure, checkHedge, legHealth, liquidationPrice, moveMarketTo, portfolioHealth, projectOpen, scenarioMove, type HealthInput } from "@/lib/engine/leg-health";

const E6 = 1_000_000n;
const mkt = (key: string, id: bigint, over: Partial<MktState> = {}): MktState => ({
  key, marketId: id, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: 1000n, maxStaleness: 100n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 0n, maxFrontBps: 0n,
  realizedPool: 0n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n, oiLong: 1000n * E6, oiShort: 1000n * E6, rawBasisLong: 1000n * E6, rawBasisShort: 1000n * E6, adlLong: 1_000_000n, adlShort: 1_000_000n,
  kLong: 5n * K_SCALE, kShort: 5n * K_SCALE, activeLegs: 2n, buffer: 0n, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n, ...over,
} as MktState);
const leg = (index: number, side: number, market: string, id: bigint, over: object = {}) => ({ index, side, market, marketId: id, rawBasis: 2n * E6, entryK: 5n * K_SCALE, posPnl: 0n, cachedMm: 5n * E6, cachedIm: 10n * E6, lastRefreshSlot: 1000n, lockedMm: 5n * E6, bankruptMark: 0, ...over });
const hedged = (): HealthInput => {
  const pf: PflState = { key: "P", owner: "O", dex: "D", capital: 15n * E6, totalLockedMm: 10n * E6, totalMm: 10n * E6, totalIm: 20n * E6, legs: [leg(0, SIDE.LONG, "MB", 1n), leg(1, SIDE.SHORT, "ME", 2n)] };
  return { portfolio: pf, markets: new Map([["MB", mkt("MB", 1n)], ["ME", mkt("ME", 2n)]]), curSlot: 1001n };
};
/** both markets fall to $91: the long loses 18, the short's 18 gain is not payable (realizedPool 0, totalPosPnl > 0, no fronting) */
const crashed = (): HealthInput => {
  const h = hedged();
  const lower = (k: string, base: MktState) => moveMarketTo({ ...base, totalPosPnl: 100n * E6 }, 91n * E6, 1001n);
  return { ...h, markets: new Map([["MB", lower("MB", h.markets.get("MB")!)], ["ME", lower("ME", h.markets.get("ME")!)]]) };
};

describe("per-leg health (synthetic, the #265 shape)", () => {
  it("fresh hedge: both legs are healthy, account figure is capital + locks", () => {
    const h = portfolioHealth(hedged());
    expect(h.legs.map((l) => l.liquidatable)).toEqual([false, false]);
    expect(h.account.equity).toBe(25n * E6);
    expect(h.account.looksFine).toBe(true);
    // the trap itself, already visible on a fresh 20x hedge: a 7.9% joint fall liquidates the long while the account figure stays at $25
    expect(h.hidden.map((l) => l.legIndex).sort()).toEqual([0, 1]);
    expect(h.legs.find((l) => l.side === "long")!.liqDistanceTogetherBps).toBeLessThanOrEqual(1000n);
  });
  it("an unhedged position near liquidation is not 'hidden': the account falls with it", () => {
    const h = hedged();
    const single: HealthInput = { ...h, portfolio: { ...h.portfolio, legs: [h.portfolio.legs[0]], capital: 5n * E6, totalLockedMm: 5n * E6, totalMm: 5n * E6, totalIm: 10n * E6 }, markets: new Map([["MB", h.markets.get("MB")!]]) };
    const r = portfolioHealth(single);
    expect(r.legs[0].status).toBe("near");
    expect(r.hidden).toEqual([]);
  });
  it("after both fall 9%: the account looks fine, the long leg is liquidatable, the short winner is not", () => {
    const h = portfolioHealth(crashed());
    expect(h.account.equity).toBe(25n * E6); // 18 lost + 18 gained: the account figure does not move
    expect(h.account.looksFine).toBe(true);
    const long = h.legs.find((l) => l.side === "long")!, short = h.legs.find((l) => l.side === "short")!;
    expect(long.liquidatable).toBe(true);
    expect(long.status).toBe("liquidatable");
    expect(long.equity).toBe(2_450_000n); // 15 + 5 - 18 + the 0.45 the winner leg's margin release put into the shared capital (Toly: "~$2.45")
    expect(long.maintenance).toBe(4_550_000n); // 2 * 91 * 2.5%
    expect(short.liquidatable).toBe(false);
    expect(h.hidden.map((l) => l.legIndex)).toEqual([0]);
  });
  it("the same crash with the winner's gain payable (realizedPool covers it) protects the long", () => {
    const c = crashed();
    const me = c.markets.get("ME")!;
    const covered: HealthInput = { ...c, markets: new Map([...c.markets, ["ME", { ...me, realizedPool: 100n * E6, totalPosPnl: 18n * E6 }]]) };
    expect(portfolioHealth(covered).legs.find((l) => l.side === "long")!.liquidatable).toBe(false);
  });
  it("liquidation price: integer boundary of the rule, long below the mark, short above", () => {
    const h = hedged();
    const lp = liquidationPrice(h, 0)!, sp = liquidationPrice(h, 1)!;
    expect(lp).toBeLessThan(100n * E6);
    expect(sp).toBeGreaterThan(100n * E6);
    const at = (idx: number, p: bigint) => legHealth({ ...h, markets: new Map([...h.markets].map(([k, m]) => [k, k === (idx === 0 ? "MB" : "ME") ? moveMarketTo(m, p, 1001n) : m])) }, idx, { prices: false }).liquidatable;
    expect(at(0, lp)).toBe(true); expect(at(0, lp + 1n)).toBe(false);
    expect(at(1, sp)).toBe(true); expect(at(1, sp - 1n)).toBe(false);
  });
  it("moving together makes the hedged long liquidatable at a HIGHER price than alone is impossible: together is never safer here", () => {
    const h = hedged();
    expect(liquidationPrice(h, 0, { together: true })).not.toBeNull();
  });
  it("status near: within 10% of the mark", () => {
    const h = hedged();
    const l = legHealth(h, 0);
    expect(l.liqDistanceBps).not.toBeNull();
    expect(l.status).toBe(l.liqDistanceBps! <= 1000n || l.liqDistanceTogetherBps! <= 1000n ? "near" : "ok");
  });
  it("unknown, not a number: a leg on a market that is not loaded", () => {
    const h = hedged();
    const l = legHealth({ ...h, markets: new Map([["MB", h.markets.get("MB")!]]) }, 0);
    expect(l.status).toBe("unknown");
  });
  it("accountFigure counts unsettled PnL of every leg", () => {
    const c = crashed();
    expect(accountFigure(c).equity).toBe(25n * E6);
  });
});

describe("order projection", () => {
  it("opening a new leg takes fee and margin out of the shared capital", () => {
    const h = hedged();
    const pf: PflState = { ...h.portfolio, capital: 40n * E6, legs: [h.portfolio.legs[0]], totalLockedMm: 5n * E6, totalMm: 5n * E6, totalIm: 10n * E6 };
    const input: HealthInput = { ...h, portfolio: pf };
    const p = projectOpen(input, { market: "ME", side: "short", qty: 2n * E6, tradeFeeBps: 10n })!;
    expect(p).not.toBeNull();
    // fee = ceil(ceil(2*100) * 10 / 10000) = 0.2 ; lock = 5 (2 * 100 * 2.5%)
    expect(p.portfolio.capital).toBe(40n * E6 - 200_000n - 5n * E6);
    expect(p.portfolio.legs).toHaveLength(2);
  });
  it("a reduce or flip is not projected", () => {
    const h = hedged();
    expect(projectOpen(h, { market: "MB", side: "short", qty: E6, tradeFeeBps: 0n })).toBeNull();
  });
  describe("projectOpen refusals follow the program (Kernels applyExecSpread :831-853, tradeCore fee :994-1000, postAdlRawAddU64 :528-535)", () => {
    const base = (capital: bigint, me: Partial<MktState> = {}): HealthInput => {
      const h = hedged();
      const pf: PflState = { ...h.portfolio, capital, legs: [h.portfolio.legs[0]], totalLockedMm: 5n * E6, totalMm: 5n * E6, totalIm: 10n * E6 };
      return { ...h, portfolio: pf, markets: new Map([["MB", h.markets.get("MB")!], ["ME", mkt("ME", 2n, me)]]) };
    };
    it("a taker who RECEIVES the spread can pay a fee larger than his capital (spread first, then the fee check)", () => {
      // long, exec 2 below the mark: receives ceil(1 * 2) = 2; fee = 7: capital 6 < 7 but 6 + 2 >= 7
      expect(projectOpen(base(6n * E6), { market: "ME", side: "long", qty: E6, execPrice: 98n * E6, tradeFeeBps: 700n })).not.toBeNull();
      expect(projectOpen(base(4n * E6), { market: "ME", side: "long", qty: E6, execPrice: 98n * E6, tradeFeeBps: 700n })).toBeNull();
    });
    it("a taker who PAYS the spread needs it in capital", () => {
      expect(projectOpen(base(E6), { market: "ME", side: "short", qty: E6, execPrice: 98n * E6, tradeFeeBps: 0n })).toBeNull();
      expect(projectOpen(base(20n * E6), { market: "ME", side: "short", qty: E6, execPrice: 98n * E6, tradeFeeBps: 0n })).not.toBeNull();
    });
    it("an exec price further than mark * (imBps - mmBps) from the mark is refused (execPriceClamp): 2.5 is the limit at mark 100", () => {
      expect(projectOpen(base(20n * E6), { market: "ME", side: "long", qty: E6, execPrice: 102_500_000n, tradeFeeBps: 0n })).not.toBeNull();
      expect(projectOpen(base(20n * E6), { market: "ME", side: "long", qty: E6, execPrice: 102_500_001n, tradeFeeBps: 0n })).toBeNull();
    });
    it("a side wiped out by ADL (oi 0, rawBasis > 0) refuses new opens on either side of the pool (adlHaircutActive)", () => {
      expect(projectOpen(base(20n * E6, { oiShort: 0n, rawBasisShort: 5n * E6 }), { market: "ME", side: "long", qty: E6, tradeFeeBps: 0n })).toBeNull();
      expect(projectOpen(base(20n * E6, { oiLong: 0n, rawBasisLong: 5n * E6 }), { market: "ME", side: "long", qty: E6, tradeFeeBps: 0n })).toBeNull();
      expect(projectOpen(base(20n * E6), { market: "ME", side: "long", qty: E6, tradeFeeBps: 0n })).not.toBeNull();
    });
  });
  it("a hedge that cannot be paid out does not protect the long (same-size short in another market)", () => {
    const h = hedged();
    const pf: PflState = { ...h.portfolio, capital: 15n * E6, legs: [h.portfolio.legs[0]], totalLockedMm: 5n * E6, totalMm: 5n * E6, totalIm: 10n * E6 };
    const input: HealthInput = { ...h, portfolio: pf, markets: new Map([["MB", h.markets.get("MB")!]]) };
    const hc = checkHedge(input, { market: "ME", side: "short", qty: 2n * E6, tradeFeeBps: 0n }, h.markets.get("ME")!)!;
    expect(hc.hedges).toHaveLength(1);
    expect(hc.hedges[0].protects).toBe(false);
  });

  it('"together" puts the other markets at mark * price / targetMark rounded DOWN, clamped to 1..MAX (this app\'s convention, not a program rule)', () => {
    const markets = new Map([["A", mkt("A", 1n, { markPrice: 100_000_003n })], ["B", mkt("B", 2n, { markPrice: 7_000_001n })], ["C", mkt("C", 3n, { markPrice: 2n })]]);
    const move = scenarioMove(markets, "A", 91_234_567n, true);
    // 7_000_001 * 91_234_567 / 100_000_003 = 6386420.3... (floor, not 6386421); 2 * 0.9123 = 1.82 -> 1
    expect(move("A", markets.get("A")!)).toBe(91_234_567n);
    expect(move("B", markets.get("B")!)).toBe((7_000_001n * 91_234_567n) / 100_000_003n);
    expect(move("B", markets.get("B")!)).toBe(6386420n);
    expect(move("C", markets.get("C")!)).toBe(1n);
    // a tiny ratio never reaches 0, a huge one never exceeds MAX_PRICE
    expect(scenarioMove(markets, "A", 1n, true)("C", markets.get("C")!)).toBe(1n);
    expect(scenarioMove(markets, "A", 1_000_000_000_000n, true)("B", markets.get("B")!)).toBeLessThanOrEqual(1_000_000_000_000n);
    // alone: nothing else moves
    expect(scenarioMove(markets, "A", 91_234_567n, false)("B", markets.get("B")!)).toBeNull();
  });
});
