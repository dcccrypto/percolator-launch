// @vitest-environment node
/**
 * PORTFOLIO-V1 GOLDEN CASES FROM PROGRAM RUNS: fixtures/leg-health/golden_portfolio.json was dumped by running the upgraded Core ELF
 * (sha256 41ffc0b7…) in LiteSVM (harness: golden_portfolio.rs.txt). "Accepted" = Liquidate mode 0 or mode 1.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { marketState, portfolioState, type MktState } from "@percolator/lean";
import { legHealth, liquidationPrice, type HealthInput } from "@/lib/engine/leg-health";

interface Case {
  name: string; story: string; slot: string; markets: Record<string, string>; portfolio: { key: string; hex: string };
  target: { legIndex: number };
  program: { liquidate: { ok: boolean; err: number | null }; liqPriceBoundary: string | null; liqPriceBoundaryTogether: string | null };
}
const golden = JSON.parse(readFileSync(join(__dirname, "fixtures", "leg-health", "golden_portfolio.json"), "utf8")) as { program: { coreElfSha256: string }; cases: Case[] };
const inputOf = (c: Case): HealthInput => ({
  portfolio: portfolioState(c.portfolio.key, Buffer.from(c.portfolio.hex, "hex")),
  markets: new Map<string, MktState>(Object.entries(c.markets).map(([k, h]) => [k, marketState(k, Buffer.from(h, "hex"))])),
  curSlot: BigInt(c.slot),
  rules: "portfolio-v1",
});

describe("golden cases (upgraded-ELF runs, portfolio-v1)", () => {
  it("were produced by the upgraded core ELF", () => {
    expect(golden.program.coreElfSha256).toBe("41ffc0b7bd73ed50d3fc9e6e409c050a6f9741c4065bbeeaa378592ed393f56a");
    expect(golden.cases.length).toBeGreaterThanOrEqual(15);
  });

  for (const c of golden.cases) {
    describe(c.name, () => {
      const input = inputOf(c);
      it("is liquidatable exactly when the program accepted a Liquidate", () => {
        const h = legHealth(input, c.target.legIndex, { prices: false });
        expect(h.liquidatable, c.story).toBe(c.program.liquidate.ok);
        expect(h.surplus < 0n || h.bankrupt).toBe(c.program.liquidate.ok);
      });
      it("has the program's liquidation price, alone and together, to the last unit", () => {
        const { liqPriceBoundary: a, liqPriceBoundaryTogether: t } = c.program;
        expect(liquidationPrice(input, c.target.legIndex)).toBe(a === null ? null : BigInt(a));
        expect(liquidationPrice(input, c.target.legIndex, { together: true })).toBe(t === null ? null : BigInt(t));
      });
    });
  }

  it("the leg-v1 hedged case is protected under portfolio-v1", () => {
    const i = inputOf(golden.cases.find((c) => c.name === "hedged-leg-at-risk")!);
    expect(legHealth(i, 0, { prices: false }).liquidatable).toBe(false);
    expect(legHealth({ ...i, rules: "leg-v1" }, 0, { prices: false }).liquidatable).toBe(true);
  });

  it("a gain on a market whose price is too old does not count, as in the program run", () => {
    const g = JSON.parse(readFileSync(join(__dirname, "fixtures", "leg-health", "golden_stale_gain.json"), "utf8"));
    const markets = new Map<string, MktState>(Object.entries(g.markets as Record<string, string>).map(([k, h]) => [k, marketState(k, Buffer.from(h, "hex"))]));
    const portfolio = portfolioState(g.portfolio.key, Buffer.from(g.portfolio.hex, "hex")), leg = portfolio.legs.find((l) => l.market === g.targetMarket)!.index;
    const at = (slot: bigint) => legHealth({ portfolio, markets, curSlot: slot, rules: "portfolio-v1" }, leg, { prices: false }).liquidatable;
    expect(g.accepted).toBe(true);
    expect(at(BigInt(g.slot))).toBe(true);
    const stale = markets.get(g.staleMarket)!, last = stale.lastOracleSlot + stale.maxStaleness; // the last slot at which the program still counts it
    expect(at(last)).toBe(false);
    expect(at(last + 1n)).toBe(true);
    // the mark that the scenario moves is a new price: with every market moving together the gain counts again
    const i: HealthInput = { portfolio, markets, curSlot: BigInt(g.slot), rules: "portfolio-v1" };
    expect(liquidationPrice(i, leg)).toBeGreaterThanOrEqual(markets.get(g.targetMarket)!.markPrice);
    expect(liquidationPrice(i, leg, { together: true })!).toBeLessThan(liquidationPrice(i, leg)!);
  });
});
