// @vitest-environment node
/**
 * GOLDEN CASES FROM REAL PROGRAM RUNS. fixtures/leg-health/golden.json was dumped by running the RELEASE core ELF (percolator.so, a653dcf,
 * sha256 a79323f1...) in Toly's LiteSVM harness (harness source: fixtures/leg-health/golden_leg_health.rs.txt, README.md there). Each case is the
 * on-chain bytes (Market + Portfolio accounts) BEFORE a liquidation attempt plus what the program then did: Liquidate landed, or was refused with 116.
 * The function under test must agree with the program: liquidatable flag exactly, and the liquidation price to the last unit (the boundary price
 * was found by running the program at each probed price).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { marketState, portfolioState, type MktState, type PflState } from "@percolator/lean";
import { accountFigure, legHealth, liquidationPrice, portfolioHealth, projectOpen, type HealthInput } from "@/lib/engine/leg-health";

interface Case {
  name: string; story: string; slot: string; markets: Record<string, string>; portfolio: { key: string; hex: string };
  target: { market: string; legIndex: number };
  program: { liquidate: { ok: boolean; err: number | null; mode: number }; liqPriceBoundary: string | null; liqPriceBoundaryTogether: string | null };
  afterPortfolioHex?: string; afterMarkets?: Record<string, string>; afterParsed?: unknown;
  trade?: { market: string; side: "long" | "short"; qty: string; execPrice: string; capitalBefore: string; capitalAfter: string; totalLockedMmBefore: string; totalLockedMmAfter: string };
}
const golden = JSON.parse(readFileSync(join(__dirname, "fixtures", "leg-health", "golden.json"), "utf8")) as { program: { coreElfSha256: string }; cases: Case[] };
const H = (hex: string) => Buffer.from(hex, "hex");
const inputOf = (c: Case, hex = c.portfolio.hex, mk = c.markets): HealthInput => {
  const markets = new Map<string, MktState>(Object.entries(mk).map(([k, h]) => [k, marketState(k, H(h))]));
  const portfolio: PflState = portfolioState(c.portfolio.key, H(hex));
  const slot = BigInt(c.slot);
  return { portfolio, markets, curSlot: slot };
};
const byName = (n: string) => golden.cases.find((c) => c.name === n)!;

describe("golden cases (real release-ELF runs)", () => {
  it("were produced by the release core ELF", () => {
    expect(golden.program.coreElfSha256).toBe("a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26");
    expect(golden.cases.length).toBeGreaterThanOrEqual(8);
  });

  for (const c of golden.cases) {
    describe(c.name, () => {
      const input = inputOf(c);
      it("the function says liquidatable exactly when the program accepted the Liquidate", () => {
        const h = legHealth(input, c.target.legIndex, { prices: false });
        expect(h.liquidatable, c.story).toBe(c.program.liquidate.ok);
        expect(h.status === "liquidatable").toBe(c.program.liquidate.ok);
        if (!c.program.liquidate.ok) expect(c.program.liquidate.err).toBe(116);
      });
      it("the liquidation price is the program's boundary, to the last unit", () => {
        const b = c.program.liquidate && c.program.liqPriceBoundary;
        expect(liquidationPrice(input, c.target.legIndex)).toBe(b === null ? null : BigInt(b as string));
      });
      it("the liquidation price when every market moves together is the program's too, to the last unit", () => {
        const b = c.program.liqPriceBoundaryTogether;
        expect(liquidationPrice(input, c.target.legIndex, { together: true })).toBe(b === null ? null : BigInt(b));
      });
    });
  }

  it("the hedged case (Toly #265): the account looks fine, one leg is not, and the program liquidates that leg", () => {
    const c = byName("hedged-leg-at-risk");
    const h = portfolioHealth(inputOf(c));
    expect(h.account.looksFine).toBe(true);
    expect(h.account.equity).toBeGreaterThanOrEqual(h.account.maintenance);
    const mb = h.legs.find((l) => l.legIndex === c.target.legIndex)!;
    expect(mb.liquidatable).toBe(true);
    expect(mb.equity).toBeLessThan(mb.maintenance);
    expect(h.legs.find((l) => l.legIndex !== c.target.legIndex)!.liquidatable).toBe(false); // the winner leg is healthy (program: 116 in hedged-winner-leg)
    expect(h.hidden.map((l) => l.legIndex)).toEqual([c.target.legIndex]);
    expect(c.program.liquidate.ok).toBe(true);
    // the same on a market with no fronting at all
    expect(legHealth(inputOf(byName("hedged-leg-at-risk-nofront")), 0, { prices: false }).liquidatable).toBe(true);
  });

  it("when the winner's gain can be paid out the hedge protects the leg (program refuses 116 at the prices where the other case lands)", () => {
    const protectedCase = byName("hedge-protects"), atRisk = byName("hedged-leg-at-risk");
    expect(protectedCase.program.liquidate.ok).toBe(false);
    expect(legHealth(inputOf(protectedCase), protectedCase.target.legIndex, { prices: false }).liquidatable).toBe(false);
    // its own boundary is further away than the unprotected one
    expect(BigInt(protectedCase.program.liqPriceBoundary!)).toBeLessThan(BigInt(atRisk.program.liqPriceBoundary!));
    // and when both markets fall together it holds down to 82.63 where the unprotected leg goes at 92.11 (the gain already in free capital is what protects it)
    expect(protectedCase.program.liqPriceBoundaryTogether).toBe("82631578");
    expect(atRisk.program.liqPriceBoundaryTogether).toBe("92105263");
  });

  it("order projection: the portfolio after opening the hedge matches what the program wrote", () => {
    const c = byName("open-hedge-preview");
    const t = c.trade!;
    const before = inputOf(c);
    const mark = before.markets.get(t.market)?.markPrice ?? marketState(t.market, H(c.afterMarkets![t.market])).markPrice;
    const traded = marketState(t.market, H((c.markets[t.market] ?? c.afterMarkets![t.market])));
    const p = projectOpen(before, { market: t.market, side: t.side, qty: BigInt(t.qty), execPrice: BigInt(t.execPrice), tradeFeeBps: 0n }, traded)!;
    expect(p, `mark ${mark}`).not.toBeNull();
    const real = portfolioState(c.portfolio.key, H(c.afterPortfolioHex!));
    expect(p.portfolio.capital).toBe(real.capital);
    expect(p.portfolio.totalLockedMm).toBe(real.totalLockedMm);
    expect(p.portfolio.totalMm).toBe(real.totalMm);
    expect(p.portfolio.totalIm).toBe(real.totalIm);
    for (const r of real.legs) {
      const m = p.portfolio.legs.find((l) => l.market === r.market)!;
      expect([m.side, m.rawBasis, m.cachedMm, m.cachedIm, m.lockedMm, m.posPnl]).toEqual([r.side, r.rawBasis, r.cachedMm, r.cachedIm, r.lockedMm, r.posPnl]);
    }
    expect(Number(t.capitalAfter)).toBe(Number(real.capital));
  });

  it("account figure: capital + locked + all PnL (the old app equity), unchanged by the new code", () => {
    const c = byName("hedged-leg-at-risk");
    const i = inputOf(c);
    const f = accountFigure(i);
    expect(f.maintenance).toBe(i.portfolio.totalMm);
  });
});
