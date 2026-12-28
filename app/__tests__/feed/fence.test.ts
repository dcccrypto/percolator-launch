// @vitest-environment node
/**
 * THE rule of the push feed: it is a signal and a display. Anything signed, an order limit and a withdrawable amount read the chain when the button is pressed.
 * Enforced by imports (only the listed files may touch lib/feed or hooks/lean/useFeed).
 */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { surfaceOf } from "@/lib/feed/surfaces";

const ROOT = join(__dirname, "..", "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || f === ".next" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
const FEED = /["'`](?:[^"'`\n]*\/)?(?:lib\/feed(?:\/[^"'`\n]*)?|feed\/(?:store|overlay|connection|limits|wants|reads|surfaces)|useFeed|usePolled|displayMarks)(?:\.tsx?)?["'`]/;
/** the whole list of places that may use the feed: the polling hooks (interval and kick only), the provider (surface, strip), and the leaves that draw a price as text */
const ALLOWED = new Set([
  "hooks/lean/useFeed.ts", "hooks/lean/usePolled.ts", "hooks/lean/useLeanEngine.ts", "hooks/lean/useLeanIndexer.ts", "hooks/lean/addons/useMarketLimits.ts",
  "components/lean/app/LeanAppProvider.tsx", "components/lean/app/DataAgeStrip.tsx", "components/lean/app/displayMarks.tsx",
  "components/lean/app/trade/LiveMark.tsx", "components/lean/app/pages/LeanAnalytics.tsx",
  "components/lean/app/markets/Day.tsx", // the price in a row of the market list: text and a mark on its axis, nothing else reads it
  "components/lean/app/trade/LeanChart.tsx", // only when the list was read, so an old chain mark is not drawn as current
]);

describe("the feed is not an input to anything signed", () => {
  const files = ["app", "components", "hooks", "lib", "scripts"].flatMap((d) => walk(join(ROOT, d))).map((f) => relative(ROOT, f));
  it("only the listed files import lib/feed or the feed hooks", () => {
    const bad = files.filter((f) => !f.startsWith("lib/feed/") && !ALLOWED.has(f)).filter((f) => FEED.test(readFileSync(join(ROOT, f), "utf8")));
    expect(bad).toEqual([]);
  });
  it("no flow, send, limit, quote, withdraw or seat module imports it", () => {
    const money = files.filter((f) => f.startsWith("lib/engine/") || f === "lib/tx.ts" || /^hooks\/use(Trade|ClosePosition|Deposit|Withdraw|CloseTradingAccount|InitUser|MoveFlow|AutoDeposit)/.test(f) || f.startsWith("hooks/lean/addons/useSeat"));
    expect(money.length).toBeGreaterThan(40);
    expect(money.filter((f) => FEED.test(readFileSync(join(ROOT, f), "utf8")))).toEqual([]);
  });
  it("a pushed mark is read in one place, as text: no hook, provider or page can reach the marks", () => {
    for (const f of files.filter((x) => !x.startsWith("lib/feed/") && !["hooks/lean/useFeed.ts", "components/lean/app/displayMarks.tsx"].includes(x) && FEED.test(readFileSync(join(ROOT, x), "utf8")))) {
      const src = readFileSync(join(ROOT, f), "utf8");
      expect(`${f}: ${/overlayMarks|getFeed|\.marks\b/.exec(src)?.[0] ?? "ok"}`).toBe(`${f}: ok`);
    }
    // of the leaf file, only the components that draw text are used elsewhere
    const users = files.filter((f) => /useDisplayMark|MarkPx/.test(readFileSync(join(ROOT, f), "utf8")));
    expect(users.sort()).toEqual(["components/lean/app/displayMarks.tsx", "components/lean/app/markets/Day.tsx", "components/lean/app/pages/LeanAnalytics.tsx", "components/lean/app/trade/LiveMark.tsx"]);
  });
  it("an event of the feed never reads over a read in flight: its callbacks may only kick(), settle and amend", () => {
    const users = files.filter((f) => /useFeed(OwnKick|MarkKick|Rows)\(/.test(readFileSync(join(ROOT, f), "utf8")) && f !== "hooks/lean/useFeed.ts");
    expect(users.sort()).toEqual(["hooks/lean/addons/useMarketLimits.ts", "hooks/lean/useLeanEngine.ts", "hooks/lean/useLeanIndexer.ts"]);
    for (const f of users) {
      const src = readFileSync(join(ROOT, f), "utf8"), calls = [...src.matchAll(/^  useFeed(?:OwnKick|MarkKick|Rows)\((?:.*\);|[\s\S]*?^  \}.*\);)$/gm)].map((m) => m[0]);
      expect([f, calls.length]).toEqual([f, (src.match(/useFeed(OwnKick|MarkKick|Rows)\(/g) ?? []).length]);
      for (const c of calls) { expect(`${f}: ${/mutate|refresh|revalidate/.exec(c)?.[0] ?? "ok"}`).toBe(`${f}: ok`); expect(c).toMatch(/kick/); }
    }
  });
  it("the pattern sees every way to import it, and nothing else", () => {
    for (const w of ['from "@/lib/feed/store"', 'import("@/lib/feed/store")', 'require("../../lib/feed")', "from '../feed/overlay'", 'from "./lean/useFeed"', 'from "./usePolled"', 'from "../displayMarks"', "import(`@/lib/feed/wants`)", 'from "./store"']) expect([w, FEED.test(w)]).toEqual([w, w !== 'from "./store"']);
    for (const w of ['"@/lib/feeds/client"', '"@/lib/engine/indexer-feed"', '"./feedback"']) expect([w, FEED.test(w)]).toEqual([w, false]);
  });
  it("every page where an amount is typed or an order is placed keeps its own read intervals; an unknown page does too", () => {
    for (const p of ["/trade", "/trade/abc", "/lean", "/earn", "/earn/abc", "/stake", "/create", "/my-markets", "/some-new-page", "/markets/x", "", null, undefined]) expect([p, surfaceOf(p)]).toEqual([p, { list: true, account: true }]);
    for (const p of ["/portfolio", "/wallet", "/faucet", "/dashboard"]) expect([p, surfaceOf(p)]).toEqual([p, { list: false, account: true }]);
    for (const p of ["/", "/markets", "/markets/", "/leaderboard", "/developers", "/analytics", "/analytics/abc", "/trader/abc"]) expect([p, surfaceOf(p)]).toEqual([p, { list: false, account: false }]);
  });
});
