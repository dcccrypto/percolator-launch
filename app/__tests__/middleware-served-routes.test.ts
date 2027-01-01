// @vitest-environment node
/** which addresses under /api the one app on the new programs answers; every other one is 410 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { __setEngineForTest } from "@/lib/engine/config";

const KEY = "So11111111111111111111111111111111111111112";
const HOST = "devnet.percolator.trade";
let calls = 0; // each call from an address of its own: the limiter counts per address and is not what is tested here
const ask = async (path: string, method = "GET") => {
  const headers = { host: HOST, "x-forwarded-for": `10.9.${(++calls >> 8) & 255}.${calls & 255}` };
  return (await middleware(new NextRequest(`https://${HOST}${path}`, { method, headers }))).status;
};
const address = (route: string) => route.replace("[symbol]", "BTC").replace("[accountIdx]", "0").replace(/\[\w+\]/g, KEY);

/** who calls each one */
const SERVED = [
  "GET /api/chart/[mint]", // the trade chart, lib/tv/lean/provider.ts
  "GET /api/health", // the uptime check, about once a minute; the smoke walk
  "GET /api/incident", // components/layout/MaintenanceBanner.tsx; the deploy check
  "GET /api/lean/candles/[symbol]", // the trade chart
  "POST /api/lean/client-error", // lib/obs/report/client.ts
  "POST /api/lean/count", // lib/obs/steps.ts
  "GET /api/lean/day", // hooks/lean/useIndexStats.ts
  "GET /api/lean/faucet", "POST /api/lean/faucet", // hooks/lean/useLeanFaucet.ts
  "POST /api/lean/feedback", // the Try page
  "GET /api/lean/feeds", "POST /api/lean/feeds", // lib/feeds/client.ts; the live price server
  "GET /api/lean/index-stats", // hooks/lean/useIndexStats.ts
  "GET /api/lean/qualifying", // lib/feeds/client.ts
  "GET /api/lean/snapshot", // lib/engine/snapshot.ts; the order servers
  "GET /api/lean/token-icon/[mint]", // components/lean/app/TokenImg.tsx
  "GET /api/lean/tokens", // lib/feeds/client.ts
  "GET /api/live-config", // hooks/useLiveMark.ts
  "GET /api/live-price", // lib/live/page-price.ts
  "GET /api/markets", // callers outside the app: the route has its own answer for this build, lib/engine/lean-markets-api.ts
  "POST /api/rpc", // every chain read of the page
];

const NOT_SERVED = [
  "POST /api/auto-fund", "GET /api/candles/[slab]", "POST /api/devnet-airdrop", "GET /api/devnet-pre-fund", "POST /api/devnet-pre-fund", "POST /api/dex/classify-pools",
  "GET /api/earn-share/[market]", "GET /api/earn-share/[market]/image", "GET /api/earn/[slab]/position/[wallet]", "GET /api/faucet", "POST /api/faucet",
  "GET /api/funding/[slab]", "GET /api/funding/global", "GET /api/insurance/[slab]", "GET /api/leaderboard", "POST /api/markets",
  "GET /api/markets/[slab]", "PATCH /api/markets/[slab]", "GET /api/markets/[slab]/logo", "POST /api/markets/[slab]/logo", "GET /api/markets/[slab]/prices",
  "GET /api/markets/[slab]/trades", "GET /api/markets/challenge", "GET /api/markets/health", "POST /api/mobile/create-market", "GET /api/obs-selftest", "GET /api/og",
  "GET /api/open-interest/[slab]", "POST /api/oracle-keeper/register", "GET /api/oracle/publishers", "GET /api/oracle/resolve/[ca]", "GET /api/perp-chart/[slab]",
  "POST /api/playground/faucet", "GET /api/playground/keeper-capacity", "GET /api/playground/keeper-cosign", "POST /api/playground/keeper-cosign",
  "POST /api/playground/keeper-register", "GET /api/playground/me", "GET /api/playground/referrals", "GET /api/playground/registered-markets", "GET /api/prices", "GET /api/prices/[slab]",
  "GET /api/rpc", "GET /api/runtime-config", "GET /api/stake/pools", "GET /api/stats", "GET /api/token-logo/[mint]", "GET /api/tokens/[mint]/logo",
  "POST /api/tokens/[mint]/logo", "GET /api/trader/[wallet]/reduce-events", "GET /api/trader/[wallet]/stats", "GET /api/trader/[wallet]/trades",
  "GET /api/trending-tokens", "GET /api/warmup/[slab]/[accountIdx]",
];

function inTheTree(dir = join(__dirname, "..", "app", "api"), at = "/api"): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return inTheTree(join(dir, e.name), `${at}/${e.name}`);
    if (!/^route\.tsx?$/.test(e.name)) return [];
    const src = readFileSync(join(dir, e.name), "utf8");
    return [...src.matchAll(/^export (?:async )?(?:function|const) (GET|POST|PUT|PATCH|DELETE)\b/gm)].map((m) => `${m[1]} ${at}`);
  });
}

const split = (line: string) => { const [method, route] = line.split(" "); return { method, path: address(route) }; };

describe("the addresses under /api that the one app answers", () => {
  beforeEach(() => { __setEngineForTest("lean"); vi.stubEnv("PLAYGROUND_GATE_ENABLED", ""); vi.stubEnv("LEAN_OLD_ROUTES", ""); });
  afterEach(() => { __setEngineForTest(null); vi.unstubAllEnvs(); });

  it("every route of app/app/api is in one of the two lists, and in only one", () => {
    expect([...SERVED, ...NOT_SERVED].sort()).toEqual(inTheTree().sort());
  });

  it.each(NOT_SERVED)("%s is gone", async (line) => { const { method, path } = split(line); expect(await ask(path, method)).toBe(410); });
  it.each(SERVED)("%s passes", async (line) => { const { method, path } = split(line); expect(await ask(path, method)).toBe(200); });
  it.each(SERVED.filter((l) => l.startsWith("GET ")))("HEAD and OPTIONS go with %s", async (line) => {
    const { path } = split(line);
    expect([await ask(path, "HEAD"), await ask(path, "OPTIONS")]).toEqual([200, 200]);
  });

  it.each([
    "/api", "/api/", "/api/nothing-here", "/api/stats/", "/api/stats?x=1", "/api/%73tats", "/%61pi/stats", "/%41PI/stats", "/api%2Fstats",
    "/API/stats", "/api/%6Darkets", "/api/lean/%73napshot", "/api/lean/token-icon/%53o11111111111111111111111111111111111111112", "/api/lean/candles/BTC/more", "/api/stats/%zz",
  ])("another spelling or an unknown address is gone: %s", async (path) => { expect(await ask(path)).toBe(410); });

  it("HEAD and OPTIONS of an address that is not served are gone too", async () => {
    expect([await ask("/api/stats", "HEAD"), await ask("/api/stats", "OPTIONS")]).toEqual([410, 410]);
  });
  it("OPTIONS of an address that is not served is gone, also where its route file answers OPTIONS", async () => { expect(await ask(`/api/earn-share/${KEY}`, "OPTIONS")).toBe(410); });
  it("a trailing slash on a served address passes", async () => { expect(await ask("/api/lean/snapshot/")).toBe(200); });
  it("pages are not touched", async () => { expect([await ask("/"), await ask("/markets"), await ask("/apiary")]).toEqual([200, 200, 200]); });

  it("with LEAN_OLD_ROUTES=on the middleware refuses none of them", async () => {
    vi.stubEnv("LEAN_OLD_ROUTES", "on");
    const answers = await Promise.all(NOT_SERVED.map((line) => { const { method, path } = split(line); return ask(path, method); }));
    expect(answers).toEqual(NOT_SERVED.map(() => 200));
  });
  it("control: the other engine serves them all, as before", async () => {
    __setEngineForTest("rust");
    expect([await ask("/api/stats"), await ask("/api/markets", "POST"), await ask("/api/playground/registered-markets")]).toEqual([200, 200, 200]);
  });
});
