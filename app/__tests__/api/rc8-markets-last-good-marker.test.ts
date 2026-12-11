// @vitest-environment node
/**
 * RC8.4: when /api/markets answers from its last good discovery copy, the body carries listAsOf (the copy's time) so the
 * UI can say "Market list from HH:MM — refreshing", and a slab a good read proved closed is dropped from that copy.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const A = "8Gmcpdiu4kPpAo3H2hVMdjtGc6Gx8Zk4ZtBYTMY2XnAB";
const B = "4zopgi4NbdPbnBisYNMkWbVizGuWKHHuKYLpxXQoT5Hy";
const h = vi.hoisted(() => ({ reads: [] as Array<Record<string, unknown>[]>, gone: new Set<string>() }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", programId: "GnwdeQrAh4qzChJeVLrM21CXXWC1akjLH3DiijwzEEYZ", vaultProgramId: "GCHhcgwPyrai8SWHEVWw3odedguFXEtJobNnWSfWBCU3", rpcUrl: "https://api.devnet.solana.com" }),
}));
vi.mock("@/lib/supabase", () => ({ getServerNetwork: () => "devnet", getServiceClient: () => { throw new Error("no supabase"); } }));
vi.mock("@/lib/lp-portfolio", () => ({ getKnownMarketLpCapitals: async () => new Map(), scanEnabledMarketLpCapitals: async () => new Map() }));
vi.mock("@/lib/market-registry", async (orig) => ({
  ...(await orig<typeof import("@/lib/market-registry")>()),
  loadMergedMarketRows: async () => null, // registry unreachable -> on-chain discovery path
}));
vi.mock("@/lib/market-list-state", async (orig) => ({
  ...(await orig<typeof import("@/lib/market-list-state")>()),
  isKnownGoneSlab: (s: string) => h.gone.has(s),
}));
vi.mock("@/lib/discovered-market-rows", async (orig) => ({
  ...(await orig<typeof import("@/lib/discovered-market-rows")>()),
  loadDiscoveredMarketRows: async () => h.reads.shift() ?? [],
}));

const row = (slab: string) => ({ slab_address: slab, symbol: slab.slice(0, 3), name: slab.slice(0, 3), last_price: 1, mark_price: 1 });
let now = 1_800_000_000_000;
async function get() {
  const { NextRequest } = await import("next/server");
  const { GET } = await import("@/app/api/markets/route");
  const res = await GET(new NextRequest("http://localhost/api/markets"));
  return { status: res.status, source: res.headers.get("X-Percolator-Data-Source"), body: (await res.json()) as { markets: { slab_address: string }[]; listAsOf?: number } };
}

describe("/api/markets last-good discovery copy", () => {
  beforeEach(() => { vi.resetModules(); h.gone.clear(); h.reads = []; vi.spyOn(Date, "now").mockImplementation(() => now); });
  afterEach(() => vi.restoreAllMocks());

  it("a live read has no listAsOf; the later empty read serves the copy with listAsOf and without the closed slab", async () => {
    h.reads = [[row(A), row(B)]];
    const live = await get();
    expect(live.source).toBe("on-chain-discovery");
    expect(live.body.listAsOf).toBeUndefined();
    const t0 = now;
    now += 60_000;
    h.gone.add(B); // a good read has since proved B closed
    h.reads = [[]]; // the next chain read comes back empty (a swallowed 429)
    const stale = await get();
    expect(stale.source).toBe("last-good");
    expect(stale.body.listAsOf).toBe(t0);
    expect(stale.body.markets.map((m) => m.slab_address)).toEqual([A]);
  });
});
