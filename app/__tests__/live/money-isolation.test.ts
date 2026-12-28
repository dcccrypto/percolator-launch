/**
 * THE rule: money is never computed from the live price. Order preview, limits, profit, margin and liquidation read the chain's mark and the program's own numbers.
 * Enforced here as a fence, by imports: only the display leaves may touch the live stream. If this fails, a file that computes money (or something it imports from the engine) reached for the live price.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "..", "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || f === ".next" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
const LIVE = /from\s+["'](@\/lib\/live(?:\/[^"']*)?|@\/hooks\/useLiveMark|(?:\.{1,2}\/)+lib\/live(?:\/[^"']*)?|(?:\.\/|\.\.\/trade\/|\.\/trade\/)LiveMark)["']/;
/** the display leaves and the chart feed: the whole list of places allowed to import the live stream */
const ALLOWED = new Set(["hooks/useLiveMark.ts", "lib/feed/connection.ts", "components/lean/app/trade/LiveMark.tsx", "components/lean/app/trade/LeanChart.tsx", "components/lean/app/trade/MarketBar.tsx", /* the price now on the ruler, and the headline price beside the name: both only write it */ "components/lean/app/trade/ChartRuler.tsx", "components/lean/app/trade/HeadPrice.tsx", "components/lean/app/shared.tsx", /* the lists of markets: they draw each row's price with LiveMark's RowPx, display only */ "components/lean/app/terminal/Rail.tsx", "components/lean/app/markets/MarketTable.tsx", "scripts/live-price-server.ts"]);

describe("money never reads the live price", () => {
  const files = ["app", "components", "hooks", "lib", "scripts"].flatMap((d) => walk(join(ROOT, d)));
  it("only the display leaves import the live stream", () => {
    const bad = files.map((f) => relative(ROOT, f)).filter((f) => !f.startsWith("lib/live/") && !ALLOWED.has(f)).filter((f) => LIVE.test(readFileSync(join(ROOT, f), "utf8")));
    expect(bad).toEqual([]);
  });
  it("the money files are not among the importers: the order page, every flow and hook of the engine, the order ticket math", () => {
    const money = files.map((f) => relative(ROOT, f)).filter((f) => f.startsWith("lib/engine/") || f.startsWith("hooks/lean/") || f === "components/lean/app/pages/LeanTrade.tsx" || /^hooks\/use(Trade|ClosePosition|Deposit|Withdraw)/.test(f) || f === "lib/trading.ts");
    expect(money.length).toBeGreaterThan(20);
    expect(money.filter((f) => LIVE.test(readFileSync(join(ROOT, f), "utf8")))).toEqual([]);
  });
  it("the leaves draw text and take no part in orders: they import no engine flow, no wallet and no transaction code", () => {
    for (const f of ["components/lean/app/trade/LiveMark.tsx", "hooks/useLiveMark.ts"]) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(src).not.toMatch(/lib\/engine\/(flows|send|lean)\b|useWallet|signTransaction|sendTransaction|useLeanActions/);
    }
  });
  it("the order page still takes its price from the market's own mark", () => {
    const src = readFileSync(join(ROOT, "components/lean/app/pages/LeanTrade.tsx"), "utf8");
    expect(src).toContain("it.markPrice"); expect(src).not.toMatch(/useLiveMark|LivePx|LiveMarkText|lib\/live/);
  });
});
