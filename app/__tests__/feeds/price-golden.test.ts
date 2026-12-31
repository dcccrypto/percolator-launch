// @vitest-environment node
/** price-golden.json is the price servers' golden.json, byte for byte (percolator-oracle-keeper src/lean/price): the page counts the cap and the depth as they do. */
import { describe, expect, it } from "vitest";
import golden from "./price-golden.json";
import { capFor, capOf, type PoolFact } from "@/lib/feeds/rules";
import { evenLiquidity, poolFee, type Curve, type Tick } from "@/lib/feeds/depth";

/** what of our own numbers is not the file's. The pools have 6 and 6 decimals: what counts of one on each side, in whole tokens and dollars */
function differs(g: typeof golden): string[] {
  const out = g.caps.flatMap((c, i) => (Math.abs(capOf(c.depthUsd, c.feeBp, c.dexVol24hUsd) - c.capUsd) < 1e-6 ? [] : [`cap ${i}`]));
  for (const p of g.pools) {
    const l = evenLiquidity(p.curve as Curve, p.ticks as unknown as Tick[]), base = Math.min(p.a, l / p.curve.root) / 1e6, quote = Math.min(p.b, l * p.curve.root) / 1e6;
    if (!(Math.abs(base - p.base) <= 1e-9 * p.base && Math.abs(quote - p.quote) <= 1e-9 * p.quote)) out.push(p.why);
  }
  return out;
}

describe("the price servers' golden numbers", () => {
  it("our caps and our pools' two sides are theirs", () => { expect(golden.caps.length).toBe(10); expect(golden.pools.length).toBe(6); expect(differs(golden)).toEqual([]); });
  it("the 8 DAMM v2 fee rows: a pool account with their bytes is read as each row's fee, to 1e-6", () => {
    expect(golden.fees.length).toBe(8);
    for (const f of golden.fees) {
      const d = Buffer.alloc(1112); d.writeBigUInt64LE(BigInt(f.first), 8); d.writeUInt8(f.kind, 16); d.writeUInt16LE(f.steps, 22); d.writeBigUInt64LE(BigInt(f.cut), 32);
      expect(Math.abs((poolFee("m2", d) as number) - f.feeBp)).toBeLessThan(1e-6);
    }
  });
  it("$100 of depth with $40,000,000 of day volume: under a dollar, so whole dollars give 0", () => {
    const p = { dex: "wp", pool: "x", quote: "s", liquidityUsd: 100, quoteSideUsd: 50, tokenSideUsd: 50, priceUsd: 1, createdAtMs: 0, feeBp: 25, vol24hUsd: 40_000_000 } as unknown as PoolFact;
    expect(capOf(100, 25, 40_000_000)).toBeLessThan(1); expect(capFor([p], { leastCapUsd: 0 }).oiCapUsd).toBe(0);
  });
  it("a changed number is seen", () => {
    const g = structuredClone(golden); g.caps[1]!.capUsd += 0.001; g.pools[2]!.quote *= 1 + 1e-6;
    expect(differs(g)).toEqual(["cap 1", g.pools[2]!.why]);
  });
  it("of three pools the two with the least depth count, and the volume in the same part; of one the one, of two both (aw9-prices-1226)", () => {
    const pool = (depth: number, vol24hUsd: number, feeBp = 25) => ({ dex: "r4", pool: "x", quote: "s", liquidityUsd: depth, quoteSideUsd: depth / 2, tokenSideUsd: depth / 2, priceUsd: 1, createdAtMs: 0, feeBp, vol24hUsd }) as unknown as PoolFact, cap = (...p: PoolFact[]) => capFor(p, { leastCapUsd: 0 }).oiCapUsd;
    const deep = pool(4_000_000, 1_000_000), a = pool(1_000_000, 100_000), b = pool(1_000_000, 100_000);
    expect(cap(deep)).toBe(4_900); expect(cap(deep, a)).toBe(6_050); expect(cap(deep, a, b)).toBe(Math.floor(capOf(2_000_000, 25, (1_200_000 * 2) / 6))); expect(cap(a, deep, b)).toBe(cap(deep, b, a));
    // two pools of a stranger, emptied after the listing, set the middle price: next to nothing may be open
    expect(cap(deep, pool(20, 0), pool(20, 0))).toBeLessThan(5); expect(golden.rule).toMatch(/of three the/);
  });
});
