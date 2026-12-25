// @vitest-environment node
/**
 * THE rule of the push feed: it is a signal and a display. Anything signed, an order limit and a withdrawable amount read the chain when the button is pressed.
 * Enforced by imports (only the listed files may touch lib/feed or hooks/lean/useFeed) and by a press that reads the chain while the feed holds a hostile mark.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { readFileSync as rf } from "node:fs";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { companions, deploymentFromManifest } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { rcTradeFlow, __clearCfgShapesForTest } from "@/lib/engine/addons/views/rc";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { rcCfgBytes, portfolioBytes, marketBytes } from "../engine/addons/rc-bytes";
import { _resetStore, applyFeedEvent, isLive, setConnected } from "@/lib/feed/store";
import { surfaceOf } from "@/lib/feed/surfaces";

const ROOT = join(__dirname, "..", "..");
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || f === ".next" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
const FEED = /["'`](?:[^"'`\n]*\/)?(?:lib\/feed(?:\/[^"'`\n]*)?|feed\/(?:store|overlay|connection|limits|wants|reads|surfaces)|useFeed|usePolled|displayMarks)(?:\.tsx?)?["'`]/;
/** the whole list of places that may use the feed: the polling hooks (interval and kick only), the provider (surface, strip), and the leaves that draw a price as text */
const ALLOWED = new Set([
  "hooks/lean/useFeed.ts", "hooks/lean/usePolled.ts", "hooks/lean/useLeanEngine.ts", "hooks/lean/useLeanIndexer.ts", "hooks/lean/addons/useMarketLimits.ts",
  "components/lean/app/LeanAppProvider.tsx", "components/lean/app/DataAgeStrip.tsx", "components/lean/app/displayMarks.tsx",
  "components/lean/app/trade/LiveMark.tsx", "components/lean/app/pages/LeanAnalytics.tsx",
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
    expect(users.sort()).toEqual(["components/lean/app/displayMarks.tsx", "components/lean/app/pages/LeanAnalytics.tsx", "components/lean/app/trade/LiveMark.tsx"]);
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

describe("a press reads the chain, whatever the feed says", () => {
  const RC = companions.riskController; void RC;
  const k = () => Keypair.generate().publicKey;
  const deployment = deploymentFromManifest({ ...JSON.parse(rf(join(__dirname, "..", "engine", "fixtures", "manifest.public.json"), "utf8")), coreRules: "rewrite-v1", propAmm: Keypair.generate().publicKey.toBase58() });
  const rcProg = k(), cfgAddr = k(), mkt = k(), lp = k(), holderOwner = k(), holderKey = k();
  const percolator = deployment.programs.percolator, dex = deployment.dex;
  function world() {
    const calls: string[] = [];
    const accts = new Map<string, { data: Buffer; owner: PublicKey }>([
      [cfgAddr.toBase58(), { data: rcCfgBytes({ percolator, dex, market: mkt, lpPortfolio: lp }), owner: rcProg }],
      [holderKey.toBase58(), { data: portfolioBytes({ dex, owner: holderOwner, capital: 5n, places: [{ market: mkt, marketId: 1n }] }), owner: percolator }],
      [mkt.toBase58(), { data: marketBytes({ marketId: 1n }), owner: percolator }],
      [lp.toBase58(), { data: portfolioBytes({ dex, owner: k() }), owner: percolator }],
    ]);
    const look = async (key: PublicKey) => { const e = accts.get(key.toBase58()); return e ? { ...e, lamports: 1, executable: false, rentEpoch: 0 } : null; };
    const conn = {
      getAccountInfo: async (key: PublicKey) => { calls.push("getAccountInfo"); return look(key); },
      getMultipleAccountsInfo: async (ks: PublicKey[]) => { calls.push("getMultipleAccountsInfo"); return Promise.all(ks.map(look)); },
      getSlot: async () => { calls.push("getSlot"); return 239; },
    } as unknown as Connection;
    const lean = new LeanAdapter(conn, deployment);
    lean.rememberAccount(holderOwner, holderKey);
    return { ctx: { conn, lean, dep: { risk: { program: rcProg } } } as unknown as AddonsContext, calls };
  }
  const mkDeps = (ctx: AddonsContext, sender: unknown): AddonFlowDeps => ({ ctx, wallet: { publicKey: holderOwner } as never, sender: sender as never, sleep: async () => {} });
  beforeEach(() => { __clearCfgShapesForTest(); _resetStore(); });
  afterEach(() => _resetStore());

  it("an opening order with a live feed that holds a mark 1000x the chain's: the limits are read from the chain and the order's limit comes from that read, not from the feed", async () => {
    // a live feed with an absurd mark for the market
    setConnected(true); applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" });
    applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: mkt.toBase58(), markE6: "999999999999999", ageMs: 1 }] });
    expect(isLive()).toBe(true);
    const run = async (withFeed: boolean) => {
      if (!withFeed) _resetStore();
      __clearCfgShapesForTest(); // both presses start knowing equally little
      const { ctx, calls } = world();
      const chainRead = vi.fn(async () => ({ marketAddress: mkt, input: { cfg: { market: mkt }, taker: { signed: 0n, recSigned: 0n }, market: { markPrice: 50_000_000n }, nowSlot: 1n, lpEquity: 0n, lpSigned: 0n, lpLock: null } as never }));
      const plan = vi.fn(async () => ({ label: "t", signers: [], instructions: [] }));
      await rcTradeFlow(mkDeps(ctx, vi.fn(async () => "sig")), { cfgAddress: cfgAddr, buys: false, qty: 1n, reduceOnly: true }, { read: chainRead as never, plan: plan as never }).catch(() => {});
      return { chainRead: chainRead.mock.calls.length, plan: plan.mock.calls.length, calls };
    };
    const live = await run(true), quiet = await run(false);
    expect(live.chainRead).toBe(1); expect(live.plan).toBe(quiet.plan);
    expect(live.calls.filter((c) => c === "getMultipleAccountsInfo").length).toBeGreaterThanOrEqual(1); // the press's own batch read
    expect(live.calls).toEqual(quiet.calls); // the same chain reads with the feed live and without it
  });
});
