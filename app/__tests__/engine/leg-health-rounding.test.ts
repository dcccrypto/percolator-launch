// @vitest-environment node
/**
 * SUB-ATOM ROUNDING, pinned against the real program. fixtures/leg-health/golden_rounding.json was dumped by the RELEASE core ELF (a653dcf) in
 * LiteSVM (harness: fixtures/leg-health/golden_leg_health.rs.txt, test `golden_leg_health_rounding`). The liquidation-price golden cases cannot show
 * rounding: their boundaries are whole atoms. This file compares the program's own bytes with the app's re-implementation of two rules:
 *   - the K the program adds on an oracle move, on markets whose long or short side was reduced by ADL (oi < rawBasis), up and down, chained;
 *   - a trade with a fee and a spread: fee = ceil(ceil(qty*mark/POS)*bps/BPS), spread = ceil(qty*|exec-mark|/POS), and the leg's rawBasis on an
 *     ADL-reduced side (the taker's own side and the other side of the pool).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { marketState, portfolioState, type MktState } from "@percolator/lean";
import { moveMarketTo, projectOpen, type HealthInput } from "@/lib/engine/leg-health";

interface KCase { name: string; market: string; steps: { price: string; slot: string; pre: string; post: string }[] }
interface TradeCase {
  name: string; market: string; portfolioKey: string; slot: string; side: "long" | "short"; qty: string; markPrice: string; execPrice: string; tradeFeeBps: string;
  before: { portfolio: string; market: string }; after: { portfolio: string; market: string };
}
const g = JSON.parse(readFileSync(join(__dirname, "fixtures", "leg-health", "golden_rounding.json"), "utf8")) as { program: { coreElfSha256: string }; kSteps: KCase[]; trades: TradeCase[] };
const H = (hex: string) => Buffer.from(hex, "hex");

describe("rounding golden (real release-ELF runs)", () => {
  it("was produced by the release core ELF", () => {
    expect(g.program.coreElfSha256).toBe("a79323f143268571169ff496118d9e8149e0eb942297a40779e5280d0d947e26");
  });

  for (const c of g.kSteps) {
    it(`${c.name}: moveMarketTo adds the program's K on every step`, () => {
      expect(c.steps.length).toBeGreaterThanOrEqual(8);
      let ups = 0, downs = 0;
      for (const s of c.steps) {
        const pre = marketState(c.market, H(s.pre));
        const post = marketState(c.market, H(s.post));
        const mine = moveMarketTo(pre, BigInt(s.price), post.lastOracleSlot);
        expect([mine.kLong, mine.kShort, mine.markPrice], `price ${s.price}`).toEqual([post.kLong, post.kShort, post.markPrice]);
        if (BigInt(s.price) > pre.markPrice) ups++; else downs++;
      }
      expect(ups).toBeGreaterThan(2);
      expect(downs).toBeGreaterThan(2);
      // the skew is real: one side of the pool is ADL-reduced
      const m = marketState(c.market, H(c.steps[0].pre));
      expect(m.oiLong !== m.rawBasisLong || m.oiShort !== m.rawBasisShort).toBe(true);
    });
  }

  for (const t of g.trades) {
    it(`${t.name}: projectOpen equals what the program wrote (fee ${t.tradeFeeBps} bps, mark ${t.markPrice}, exec ${t.execPrice})`, () => {
      const market = marketState(t.market, H(t.before.market));
      const portfolio = portfolioState(t.portfolioKey, H(t.before.portfolio));
      const input: HealthInput = { portfolio, markets: new Map<string, MktState>([[t.market, market]]), curSlot: BigInt(t.slot) };
      const p = projectOpen(input, { market: t.market, side: t.side, qty: BigInt(t.qty), execPrice: BigInt(t.execPrice), tradeFeeBps: BigInt(t.tradeFeeBps) })!;
      expect(p).not.toBeNull();
      const real = portfolioState(t.portfolioKey, H(t.after.portfolio));
      const realMkt = marketState(t.market, H(t.after.market));
      expect([p.portfolio.capital, p.portfolio.totalLockedMm, p.portfolio.totalMm, p.portfolio.totalIm]).toEqual([real.capital, real.totalLockedMm, real.totalMm, real.totalIm]);
      expect(p.portfolio.legs.filter((l) => l.rawBasis > 0n).length).toBe(real.legs.filter((l) => l.rawBasis > 0n).length);
      for (const r of real.legs.filter((l) => l.rawBasis > 0n)) {
        const m = p.portfolio.legs.find((l) => l.market === r.market)!;
        expect([m.side, m.rawBasis, m.entryK, m.cachedMm, m.cachedIm, m.lockedMm, m.posPnl]).toEqual([r.side, r.rawBasis, r.entryK, r.cachedMm, r.cachedIm, r.lockedMm, r.posPnl]);
      }
      const pm = p.markets.get(t.market)!;
      expect([pm.oiLong, pm.oiShort, pm.rawBasisLong, pm.rawBasisShort]).toEqual([realMkt.oiLong, realMkt.oiShort, realMkt.rawBasisLong, realMkt.rawBasisShort]);
    });
  }

  it("the trade fixtures contain a fee, a spread, and a trade on each ADL-reduced side", () => {
    const names = g.trades.map((t) => t.name);
    for (const n of ["adl-short-increase-victim", "adl-short-side-counterparty-opens-long", "adl-long-increase-victim", "adl-long-side-counterparty-opens-short"]) expect(names).toContain(n);
    for (const t of g.trades) { expect(BigInt(t.tradeFeeBps)).toBeGreaterThan(0n); expect(t.execPrice).not.toBe(t.markPrice); }
  });
});
