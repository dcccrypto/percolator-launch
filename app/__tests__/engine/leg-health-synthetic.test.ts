// @vitest-environment node
/**
 * Hand-built states shaped like Toly #265 (helpers/hedged.ts), worked by hand against the rule in the header of lib/engine/leg-health.ts.
 * The rule itself is the SDK's; these cover the app's figures: which test is shown, the distance, "near", and who is "hidden".
 */
import { describe, it, expect } from "vitest";
import { STATUS } from "@percolator/lean";
import { NEAR_LIQUIDATION_BPS, portfolioHealth } from "@/lib/engine/leg-health";
import { E6, MB, ME, legSpec, market, state } from "./helpers/hedged";

const by = (h: ReturnType<typeof portfolioHealth>, side: "long" | "short") => h.legs.find((l) => l.side === side)!;
/** both markets fall to $91: the long loses 18, the short's 18 gain cannot be paid out */
const crashed = () => state({ mb: market(1n, 91n * E6), me: market(2n, 91n * E6) });

describe("per-position health (synthetic, the #265 shape)", () => {
  it("fresh hedge: both legs can be taken over at exactly the hand-computed prices, both near, neither liquidatable", () => {
    const h = portfolioHealth(state());
    expect(h.legs.map((l) => l.liquidatable)).toEqual([false, false]);
    expect(h.account).toEqual({ equity: 25n * E6, maintenance: 10n * E6, looksFine: true });
    // long: 2p - 180 < ceil(p / 20) first holds at 92.307692; short: 220 - 2p < ceil(p / 20) first holds at 107.317074
    expect([by(h, "long").liqPrice, by(h, "long").liqDistanceBps]).toEqual([92_307_692n, 769n]);
    expect([by(h, "short").liqPrice, by(h, "short").liqDistanceBps]).toEqual([107_317_074n, 731n]);
    expect(h.legs.map((l) => l.status)).toEqual(["near", "near"]);
    expect(h.hidden.map((l) => l.side)).toEqual(["short", "long"]); // nearest first
  });
  it("status ok: a liquidation price further than 10% from the mark", () => {
    const h = portfolioHealth(state({ capital: 100n * E6, legs: [legSpec("MB")] }));
    expect(h.legs[0].liqDistanceBps!).toBeGreaterThan(NEAR_LIQUIDATION_BPS);
    expect(h.legs[0].status).toBe("ok");
    expect(h.hidden).toEqual([]);
  });
  it("an unhedged position near liquidation is not 'hidden': the account falls with it", () => {
    const h = portfolioHealth(state({ capital: 5n * E6, legs: [legSpec("MB")] }));
    expect(h.legs[0].status).toBe("near");
    expect(h.hidden).toEqual([]);
  });
  it("after both fall 9%: the account looks fine, the long leg is liquidatable, the short winner is not", () => {
    const h = portfolioHealth(crashed());
    expect(h.account).toEqual({ equity: 25n * E6, maintenance: 9_100_000n, looksFine: true }); // 18 lost + 18 gained; 2 * 2 * 91 * 2.5%
    const long = by(h, "long"), short = by(h, "short");
    expect([long.liquidatable, long.status, long.basis, long.bankrupt]).toEqual([true, "liquidatable", "position", false]);
    expect(long.equity).toBe(2_450_000n); // 15 + 5 - 18 + the 0.45 the winner's margin release put into the shared money
    expect(long.maintenance).toBe(2_730_000n); // three fifths of 2 * 91 * 2.5%
    expect(long.surplus).toBe(-280_000n);
    expect(long.liqDistanceBps).toBe(0n);
    expect(short.liquidatable).toBe(false);
    expect(h.hidden.map((l) => l.side)).toEqual(["long"]);
  });
  it("the same crash with the winner's gain payable (the pool holds it) protects the long", () => {
    const h = portfolioHealth(state({ mb: market(1n, 91n * E6), me: market(2n, 91n * E6, { realizedPool: 100n * E6, totalPosPnl: 0n }) }));
    expect(by(h, "long").liquidatable).toBe(false);
  });
  it("an unpaid gain counts for the account test only while its market's price is young", () => {
    const at = (meLast: bigint) => by(portfolioHealth(state({ mb: market(1n, 91_450_000n), me: market(2n, 98n * E6, { lastOracleSlot: meLast }) })), "long");
    const young = at(1_000n);
    expect([young.liquidatable, young.basis, young.equity, young.maintenance]).toEqual([false, "position", 3n * E6, 2_743_500n]);
    const stale = at(800n); // older than maxStaleness (100 slots) at slot 1001
    expect([stale.liquidatable, stale.basis, stale.equity, stale.maintenance]).toEqual([true, "account", 7_900_000n, 9_472_500n]);
  });
  it("an account that owes more than it has free is broke: every position can be closed", () => {
    const h = portfolioHealth(state({ mb: market(1n, 50n * E6) }));
    expect(h.legs.map((l) => [l.bankrupt, l.liquidatable, l.equity])).toEqual([[true, true, 0n], [true, true, 0n]]);
    expect(h.account.looksFine).toBe(false);
    expect(h.hidden).toEqual([]);
  });
  it("unknown, not a number: a leg on a market that is closing", () => {
    const h = portfolioHealth(state({ me: market(2n, 100n * E6, { status: STATUS.WINDDOWN }) }));
    const l = by(h, "short");
    expect([l.status, l.liqPrice, l.liqDistanceBps, l.liquidatable]).toEqual(["unknown", null, null, false]);
    expect(l.unknownReason).toMatch(/closing/);
    expect(by(h, "long").status).not.toBe("unknown");
  });
  it("a flat place that only holds an unpaid gain is not a position, and its gain counts in the account figure", () => {
    const h = portfolioHealth(state({ legs: [legSpec("MB"), legSpec("ME", { side: 0, rawBasis: 0n, mm: 0n, im: 0n, posPnl: 3n * E6 })] }));
    expect(h.legs.map((l) => l.market)).toEqual([MB.toBase58()]);
    expect(h.account.equity).toBe(15n * E6 + 5n * E6 + 3n * E6);
    expect(h.legs.some((l) => l.market === ME.toBase58())).toBe(false);
  });
});
