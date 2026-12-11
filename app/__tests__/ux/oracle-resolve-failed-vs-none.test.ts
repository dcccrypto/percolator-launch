// @vitest-environment node
/**
 * Council ux1209-4038 r3 #2: /api/oracle/resolve answered the same 404 "No price feed" when the pool source FAILED
 * (DexScreener HTTP error / timeout), and the wizard reads 404 as a definitive "no feed". A failed source is now a 503
 * ("couldn't check, retry"); a clean empty answer stays 404.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const cache = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }));
vi.mock("@/lib/bounded-ttl-cache", () => ({
  BoundedTtlCache: class {
    get(k: string) { return cache.get(k); }
    set(k: string, v: unknown) { cache.set(k, v); }
  },
}));
const owner = vi.hoisted(() => ({ classify: vi.fn() }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("@/lib/dex-pool-owner", async (orig) => ({ ...(await orig<typeof import("@/lib/dex-pool-owner")>()), classifyPoolsByOwner: owner.classify }));

import { GET } from "@/app/api/oracle/resolve/[ca]/route";
import { JUPITER_PRICE_URL } from "@/lib/jupiter-price";

const SOL = "So11111111111111111111111111111111111111112";
const SOL_POOL = "BGm1tav58oGcsQJehL9WXBFXF7D27vZsKefj4xJKD5Y"; // a SOL/USDC Meteora DLMM pool (raydium is withheld for new markets)
const resolve = (ca: string) => GET(new NextRequest(`http://localhost/api/oracle/resolve/${ca}`), { params: Promise.resolve({ ca }) });
const calls: string[] = [];

function stubFetch(o: { dex?: unknown; dexStatus?: number; jup?: unknown; jupStatus?: number }) {
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(url);
    if (url.includes("dexscreener")) return new Response(JSON.stringify(o.dex ?? { pairs: [] }), { status: o.dexStatus ?? 200 });
    if (url.startsWith(JUPITER_PRICE_URL)) return new Response(JSON.stringify(o.jup ?? {}), { status: o.jupStatus ?? 200 });
    return new Response("unexpected", { status: 599 });
  }));
}

beforeEach(() => {
  calls.length = 0;
  cache.get.mockReturnValue(undefined);
  owner.classify.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const MINT = "LRxbtkvPfpctgR6MS52MAwtobrCCY9KiJgKMmpPpump";
describe("/api/oracle/resolve: failed source vs no feed", () => {
  it("DexScreener HTTP 429 and no Jupiter price -> 503, not 404", async () => {
    stubFetch({ dexStatus: 429, jupStatus: 429 });
    const r = await resolve(MINT);
    expect(r.status).toBe(503);
  });
  it("DexScreener answers with no pairs and no Jupiter price -> 404 no feed", async () => {
    stubFetch({ dex: { pairs: [] } });
    const r = await resolve(MINT);
    expect(r.status).toBe(404);
  });
  // RC8.5: any source that errored, not only DexScreener.
  it("DexScreener answers with no pairs but Jupiter errors -> 503, not 404", async () => {
    stubFetch({ dex: { pairs: [] }, jupStatus: 500 });
    const r = await resolve(MINT);
    expect(r.status).toBe(503);
  });
  it("DexScreener errors and Jupiter answers without this mint -> 503", async () => {
    stubFetch({ dexStatus: 500, jup: {} });
    const r = await resolve(MINT);
    expect(r.status).toBe(503);
  });
  // RC9 (council r2 #8)
  it("Jupiter 404 (host says nothing for this mint) + DexScreener clean empty -> 404 no feed (C29)", async () => {
    stubFetch({ dex: { pairs: [] }, jupStatus: 404 });
    const r = await resolve(MINT);
    expect(r.status).toBe(404);
  });
  it("Jupiter 200 with a non-JSON body + DexScreener clean empty -> 503, not a definitive 404", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (url.includes("dexscreener")) return new Response(JSON.stringify({ pairs: [] }), { status: 200 });
      if (url.startsWith(JUPITER_PRICE_URL)) return new Response("<html>maintenance</html>", { status: 200 });
      return new Response("unexpected", { status: 599 });
    }));
    const r = await resolve(MINT);
    expect(r.status).toBe(503);
  });
});
