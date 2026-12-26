// @vitest-environment node
/** price-golden.json is the price servers' golden.json, byte for byte (percolator-oracle-keeper src/lean/price): the page counts the cap and the depth as they do. */
import { describe, expect, it } from "vitest";
import golden from "./price-golden.json";
import { capOf } from "@/lib/feeds/rules";
import { evenLiquidity, type Curve, type Tick } from "@/lib/feeds/depth";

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
  it("our caps and our pools' two sides are theirs", () => { expect(golden.caps.length).toBe(8); expect(golden.pools.length).toBe(6); expect(differs(golden)).toEqual([]); });
  it("a changed number is seen", () => {
    const g = structuredClone(golden); g.caps[1]!.capUsd += 0.001; g.pools[2]!.quote *= 1 + 1e-6;
    expect(differs(g)).toEqual(["cap 1", g.pools[2]!.why]);
  });
});
