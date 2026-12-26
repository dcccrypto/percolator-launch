/** A unit of a market may be 1,000 or 1,000,000 tokens. What is shown per token must equal what is signed, both ways, also for very small prices. */
import { describe, expect, it } from "vitest";
import { tickerOf, tokenLimitText, tokenPxText, tokenQty, tokenQtyText, tokensPer, toUnits } from "@/lib/engine/per-token";
import { displaySymbol, UNIT_EXPS } from "@/lib/feeds/user-policy";

/** a seeded generator: a failure repeats */
let seed = 1n;
const rnd = (below: bigint): bigint => { seed = (seed * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % (1n << 64n); return (seed >> 8n) % below; };
/** "$1,234.5600" as a whole number at `decimals` */
const read = (text: string, decimals: number): bigint => {
  const [w, f = ""] = text.replace(/0\.0([₀-₉]+)/, (_, n: string) => `0.${"0".repeat(Number([...n].map((c) => "₀₁₂₃₄₅₆₇₈₉".indexOf(c)).join("")))}`).replace(/[$,]/g, "").split(".");
  expect(f.length).toBeLessThanOrEqual(decimals);
  return BigInt(w!) * 10n ** BigInt(decimals) + BigInt(f.padEnd(decimals, "0") || "0");
};

describe("tickers", () => {
  it("the unit's front comes off again, and only the one the unit put there", () => {
    for (const s of ["PENGU", "FARTCOIN", "1000SATS", "1MBABY", "1000", "M"]) for (const u of UNIT_EXPS) expect(tickerOf(displaySymbol(s, u), u)).toBe(s);
    expect(tickerOf("1000SATS", -6)).toBe("1000SATS");
  });
  it("tokens per unit", () => {
    expect(UNIT_EXPS.map((u) => tokensPer({ unitExp: u }))).toEqual([1n, 1_000n, 1_000_000n]);
    expect(tokensPer({})).toBe(1n); expect(tokensPer(null)).toBeNull(); expect(tokensPer({ unitExp: null })).toBeNull(); // not known is never "one"
  });
});

describe("sizes", () => {
  it("what is shown signs as the same size; what is typed never signs as more, and less than one signable step short", () => {
    for (const per of [1n, 1_000n, 1_000_000n]) for (let i = 0; i < 500; i++) {
      const q = rnd(10n ** 15n); expect(toUnits(tokenQty(q, per), per)).toBe(q);
      const typed = rnd(10n ** 18n), signed = tokenQty(toUnits(typed, per), per);
      expect(signed <= typed).toBe(true); expect(typed - signed < per).toBe(true);
    }
  });
  it("reads with separators, in tokens", () => {
    expect(tokenQtyText(2_873_000_000n, 1_000n)).toBe("2,873,000");
    expect(tokenQtyText(-1_500_000n, 1n)).toBe("1.5");
    expect(tokenQtyText(null, 1n)).toBe("–");
  });
});

describe("prices", () => {
  it("one token's price, also very small", () => {
    expect(tokenPxText(69_620_000n, 1_000n)).toBe("$0.06962");
    expect(tokenPxText(23_410_000n, 1_000_000n)).toBe("$0.0₄2341");
    expect(tokenPxText(100_000n, 1_000_000n)).toBe("$0.0₆1");
  });
  it("a limit is never shown stricter than what is signed: a buy's up, a sell's down, within the shown digits", () => {
    for (const per of [1n, 1_000n, 1_000_000n]) for (let i = 0; i < 2_000; i++) {
      const px = 1n + rnd(10n ** (1n + rnd(14n))), e = per === 1n ? 0 : per === 1_000n ? 3 : 6;
      const up = read(tokenLimitText(px, true, per), 6 + e), down = read(tokenLimitText(px, false, per), 6 + e);
      expect(up >= px).toBe(true); expect(down <= px).toBe(true);
      // and not far off: one step of the shown digits, which is at most a thousandth of the price (a cent above $1,000)
      expect((up - down) * 500n <= px || up - down <= per * 10_000n).toBe(true);
    }
  });
});
