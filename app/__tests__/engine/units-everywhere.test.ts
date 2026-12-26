// @vitest-environment node
/**
 * One market has one price per token, whatever unit it counts in. Two things hold that together: every text about a price or a size says the same for a unit of 1, 1,000 and 1,000,000 tokens and a
 * dash when the unit is not known; and no file of the app works a price out by itself. How a market gets its unit, listed or not: addons/pushfeed-listing.test.ts.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { countZeros, livePxText, tokenFillText, tokenLimitText, tokenPxText, tokenQtyText, tokenUsd, tokensPer, unitUsdText, type Per } from "@/lib/engine/per-token";
import { oldPriceLine } from "@/lib/engine/addons/views/market-stale";
import { filledText, underText } from "@/lib/engine/addons/seat/words";
import { limitsLines } from "@/lib/engine/addons/views/limits";
import { leanLines } from "@/lib/tv/lean/lines";
import { fillMarks } from "@/lib/tv/lean/marks";

/** PENGU at $0.003271 and a holding of 5,000,000 of it, as each unit says it */
const PRICE = 3_271n, HELD = 5_000_000_000_000n;
const as = (per: bigint) => ({ px: PRICE * per, q: HELD / per });
const at = new Date(1_790_000_000_000).toISOString();
const theme = { bg: "#000000", long: "#0f0", short: "#f00", accent: "#88f", text: "#fff", dim: "#888" } as never;
const SAY: Record<string, (px: bigint, q: bigint, per: Per) => string> = {
  "price": (px, _q, per) => tokenPxText(px, per),
  "live price": (px, _q, per) => livePxText(px, per).replace(/0+$/, ""), // a price per 1,000 has a digit more to show, and it is always there
  "limit of a buy": (px, _q, per) => tokenLimitText(px, true, per),
  "limit of a sell": (px, _q, per) => tokenLimitText(px, false, per),
  "an indexed fill": (px, _q, per) => unitUsdText(Number(px) / 1e6, per),
  "size": (_px, q, per) => tokenQtyText(q, per),
  "size of a fill": (_px, q, per) => tokenFillText(q, per),
  "a filled order": (px, q, per) => filledText({ px, qty: q, exit: false }, true, "PENGU", per),
  "a close by the margin": (px, q, per) => underText({ broke: false, px, qty: q }, 1_000n, per, "PENGU"),
  "a forced close": (px, q, per) => underText({ broke: false, forced: true, px, qty: q }, 1_000n, per, "PENGU"),
  "an old price": (px, _q, per) => oldPriceLine(px, 900n, per),
  "lines on the chart": (px, _q, per) => JSON.stringify(leanLines({ mark: px, entry: px, liq: px, close: px }, per, "mark", theme)),
  "fills on the chart": (px, q, per) => JSON.stringify(fillMarks([{ tx_signature: "s", leg_index: 0, side: "long", size: q.toString(), price: Number(px) / 1e6, created_at: at, is_liquidation: false, kind: "trade" }] as never, per, theme)),
};
describe("the same words for every unit", () => {
  it.each(Object.entries(SAY))("%s", (_n, say) => {
    const one = say(as(1n).px, as(1n).q, 1n);
    for (const per of [1_000n, 1_000_000n]) expect(say(as(per).px, as(per).q, per)).toBe(one);
    // the unit is not known: neither the contract's figure nor another
    const none = say(as(1_000n).px, as(1_000n).q, null);
    expect(none).not.toMatch(/3\.27|0\.00327|3271|5,?000|5,?000,?000/);
  });
  it("what the position can close at once is left out, not guessed", () => {
    const v = new Proxy({}, { get: () => 5_000_000n }) as never;
    expect(limitsLines(v, 1n, 1_000n, "PENGU").join(" ")).toContain("5000.00 PENGU close"); expect(limitsLines(v, 1n, null, "PENGU").join(" ")).not.toContain("PENGU");
  });
  it("no market and no unit is not a unit of one", () => { expect([tokensPer(null), tokensPer({ unitExp: null })]).toEqual([null, null]); expect(tokenUsd(1n, null)).toBeNaN(); });
});

describe("zeros are counted from four on", () => {
  it.each([["$0.00001951", "$0.0\u20841951"], ["$0.0001951", "$0.0001951"], ["$0.000000000012", "$0.0\u2081\u208012"], ["-0.00001951", "-0.0\u20841951"], ["$10.00001", "$10.00001"], ["$0.00", "$0.00"], ["$0.0000", "$0.0000"], ["1,250.00001", "1,250.00001"]])("%s is %s", (a, b) => expect(countZeros(a)).toBe(b));
});

describe("no page works a price out by itself", () => {
  const app = join(__dirname, "../.."), files: string[] = [];
  const walk = (d: string) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n) && !/\.test\.|\.d\.ts$/.test(n)) files.push(p); } };
  for (const d of ["components/lean", "hooks/lean", "lib/engine", "lib/live", "lib/tv"]) walk(join(app, d));
  const hits = (re: RegExp, except: readonly string[]) => files.flatMap((f) => { const at = relative(app, f); return except.includes(at) ? [] : readFileSync(f, "utf8").split("\n").flatMap((l, i) => (re.test(l) && !/^\s*(\*|\/\/|\/\*\*)/.test(l) ? [`${at}:${i + 1}`] : [])); });
  it("the text of a price is made in one place (per-token.ts)", () => { expect(files.length).toBeGreaterThan(150); expect(hits(/\bformatMarkPrice\(/, ["lib/engine/per-token.ts"])).toEqual([]); });
  // useIndexStats only compares it with a major's own index
  it("a market's price is made into dollars in one place", () => expect(hits(/(markPrice|\.px|\bentry|liqPrice)\)\s*\/\s*1e6/, ["hooks/lean/useIndexStats.ts"])).toEqual([]));
  // protocol.ts only names the price servers' key of a unit
  it("the unit's factor is worked out in one place", () => expect(hits(/unitExp\s*===?\s*-(9|12)|10n?\s*\*\*\s*[^;]*unitExp/, ["lib/engine/per-token.ts", "lib/live/protocol.ts"])).toEqual([]));
  it("every text about a price is told the unit", () => {
    const calls = files.flatMap((f) => readFileSync(f, "utf8").split("\n").filter((l) => /\b(liqPriceCell|hiddenRiskText|limitsLines|underText|filledText|tradeGate)\(/.test(l) && !/export (function|const)/.test(l)).map((l) => [relative(app, f), /\bper(Of)?\b/.test(l)] as const));
    expect(calls.length).toBeGreaterThan(5); expect(calls.filter(([, ok]) => !ok)).toEqual([]);
  });
});
