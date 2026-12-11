// @vitest-environment node
/**
 * RC6 r4c: /api/markets with nothing cached and a failing chain read serves NEXT_PUBLIC_V22_MARKETS_JSON
 * (the live markets, set in env) instead of the "unavailable" answer. Without it the answer is unavailable.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", programId: "GnwdeQrAh4qzChJeVLrM21CXXWC1akjLH3DiijwzEEYZ", vaultProgramId: "GCHhcgwPyrai8SWHEVWw3odedguFXEtJobNnWSfWBCU3", rpcUrl: "https://api.devnet.solana.com" }),
}));
vi.mock("@/lib/supabase", () => ({ getServerNetwork: () => "devnet", getServiceClient: () => { throw new Error("no supabase"); } }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => ({ getMultipleAccountsInfo: async () => { throw new Error("429 Too Many Requests"); } }) }));
vi.mock("@/lib/lp-portfolio", () => ({ getKnownMarketLpCapitals: async () => new Map(), scanEnabledMarketLpCapitals: async () => new Map() }));
vi.mock("@/lib/playground-registered-markets", () => ({ readRegisteredMarkets: async () => { throw new Error("429"); } }));
const boom = async () => { throw new Error("429 Too Many Requests: max usage reached"); };
vi.mock("@/lib/v22/discovery", async (orig) => ({ ...(await orig<typeof import("@/lib/v22/discovery")>()), discoverMarkets: boom }));
vi.mock("@percolatorct/sdk", async (orig) => ({ ...(await orig<typeof import("@percolatorct/sdk")>()), discoverMarkets: boom }));

const SLAB = "8Gmcpdiu4kPpAo3H2hVMdjtGc6Gx8Zk4ZtBYTMY2XnAB";

async function get() {
  const { NextRequest } = await import("next/server");
  const { GET } = await import("@/app/api/markets/route");
  const res = await GET(new NextRequest("http://localhost/api/markets"));
  return { status: res.status, source: res.headers.get("X-Percolator-Data-Source"), body: (await res.json()) as { markets: { slab_address: string; symbol: string }[]; unavailable?: boolean; listAsOf?: number } };
}

describe("GET /api/markets cold start, nothing cached, chain read 429s", () => {
  beforeEach(() => { vi.resetModules(); process.env.NEXT_PUBLIC_V22 = "1"; });
  afterEach(() => { delete process.env.NEXT_PUBLIC_V22; delete process.env.NEXT_PUBLIC_V22_MARKETS_JSON; });

  it("with the env list: serves it", async () => {
    process.env.NEXT_PUBLIC_V22_MARKETS_JSON = JSON.stringify([{ slab_address: SLAB, symbol: "PUMP" }, { nope: 1 }]);
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body.markets.map((m) => m.slab_address)).toEqual([SLAB]);
    expect(r.body.markets[0].symbol).toBe("PUMP");
  });

  it("RC8.5: the market-meta row schema ('slab') is served too", async () => {
    process.env.NEXT_PUBLIC_V22_MARKETS_JSON = JSON.stringify([{ slab: SLAB, symbol: "PUMP", name: "Pump" }]);
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body.markets.map((m) => m.slab_address)).toEqual([SLAB]);
  });

  it("RC9: the env list is marked (listAsOf), and a slab a good read proved closed is left out", async () => {
    process.env.NEXT_PUBLIC_V22_MARKETS_JSON = JSON.stringify([{ slab_address: SLAB, symbol: "PUMP" }]);
    const r = await get();
    expect(typeof r.body.listAsOf).toBe("number");
    const { rememberGoneSlab } = await import("@/lib/market-list-state");
    rememberGoneSlab(SLAB);
    const r2 = await get();
    expect(r2.body.markets.map((m) => m.slab_address)).toEqual([]);
    const { resetKnownGoneSlabs } = await import("@/lib/market-list-state");
    resetKnownGoneSlabs();
  });

  it("without the env list: still the unavailable answer", async () => {
    const r = await get();
    expect(r.status).toBe(503);
    expect(r.body.unavailable).toBe(true);
  });

  it("a malformed env value is ignored (unavailable, not a crash)", async () => {
    process.env.NEXT_PUBLIC_V22_MARKETS_JSON = "{not json";
    expect((await get()).status).toBe(503);
  });
});
