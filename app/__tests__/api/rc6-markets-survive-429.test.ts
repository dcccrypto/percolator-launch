// @vitest-environment node
/**
 * RC6 #2: /api/markets (no-Supabase discovery path) never empties the list on a 429. The last good
 * list is served when the chain read throws, comes back empty, or is slower than the budget; the slow
 * read still lands in the background; a recent copy is not re-read at all.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PublicKey } from "@solana/web3.js";

const STAKE_POOL_PDA = new PublicKey("So11111111111111111111111111111111111111112");
const MINT = new PublicKey("DJ54k4wH92NTtNP8RuHAwG8si1bevXEknzctDdqYN8eC");
const PROG = new PublicKey("GnwdeQrAh4qzChJeVLrM21CXXWC1akjLH3DiijwzEEYZ");
const SLAB = new PublicKey(new Uint8Array(32).fill(7));

const mocks = vi.hoisted(() => ({ mode: "ok" as "ok" | "throw" | "empty" | "hang", discovered: [] as unknown[], calls: 0 }));

vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn(), captureMessage: vi.fn() }));
vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", programId: "GnwdeQrAh4qzChJeVLrM21CXXWC1akjLH3DiijwzEEYZ", vaultProgramId: "GCHhcgwPyrai8SWHEVWw3odedguFXEtJobNnWSfWBCU3", rpcUrl: "https://api.devnet.solana.com" }),
}));
vi.mock("@/lib/supabase", () => ({ getServerNetwork: () => "devnet", getServiceClient: () => { throw new Error("no supabase"); } }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => ({ getMultipleAccountsInfo: async (keys: unknown[]) => keys.map(() => null) }) }));
vi.mock("@/lib/lp-portfolio", () => ({ getKnownMarketLpCapitals: async () => new Map(), scanEnabledMarketLpCapitals: async () => new Map() }));
vi.mock("@/lib/playground-registered-markets", () => ({ readRegisteredMarkets: async () => [{ slabAddress: SLAB.toBase58(), symbol: "CTRL", label: "Ctrl", mainnetCA: "CbcyNo7m1amFWqEQm2m4PLv1UNvpcL3C1Ujm6AkzpKoU" }] }));
const discover = async () => {
  mocks.calls++;
  if (mocks.mode === "throw") throw new Error("429 Too Many Requests: max usage reached");
  if (mocks.mode === "empty") return [];
  if (mocks.mode === "hang") return new Promise(() => {});
  return mocks.discovered;
};
vi.mock("@/lib/v22/discovery", async (orig) => ({ ...(await orig<typeof import("@/lib/v22/discovery")>()), discoverMarkets: discover }));
vi.mock("@percolatorct/sdk", async (orig) => {
  const actual = await orig<typeof import("@percolatorct/sdk")>();
  return { ...actual, discoverMarkets: discover, deriveStakePool: () => [STAKE_POOL_PDA], isV17Account: () => false };
});

const market = { slabAddress: SLAB, programId: PROG, configV17: { collateralMint: MINT, marketauth: STAKE_POOL_PDA, oracleMode: 3, markEwmaE6: 100_000_000n, tradeFeeBps: 10n } };

async function get() {
  const { NextRequest } = await import("next/server");
  const { GET } = await import("@/app/api/markets/route");
  const res = await GET(new NextRequest("http://localhost/api/markets"));
  return { status: res.status, source: res.headers.get("X-Percolator-Data-Source"), body: (await res.json()) as { markets?: { slab_address: string }[] } };
}

describe("GET /api/markets under a rate-limited chain", () => {
  let now = 1_800_000_000_000;
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    mocks.mode = "ok"; mocks.calls = 0; mocks.discovered = [market];
    process.env.NEXT_PUBLIC_V22 = "1";
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); delete process.env.NEXT_PUBLIC_V22; });

  for (const failure of ["throw", "empty"] as const) {
    it(`a ${failure} read after a good one still lists the market (last-good), not an error`, async () => {
      const first = await get();
      expect(first.body.markets?.map((m) => m.slab_address)).toEqual([SLAB.toBase58()]);
      now += 60_000; // past the short memo: a real read is attempted
      mocks.mode = failure;
      const second = await get();
      expect(second.status).toBe(200);
      expect(second.source).toBe("last-good");
      expect(second.body.markets?.map((m) => m.slab_address)).toEqual([SLAB.toBase58()]);
    });
  }

  it("a read that never answers is cut at the budget and the last good list is served", async () => {
    await get();
    now += 60_000;
    mocks.mode = "hang";
    const p = get();
    await vi.advanceTimersByTimeAsync(7_000);
    const r = await p;
    expect(r.source).toBe("last-good");
    expect(r.body.markets?.length).toBe(1);
  });

  it("a recent copy is served without reading the chain again", async () => {
    await get();
    const calls = mocks.calls;
    now += 5_000;
    mocks.mode = "throw";
    const r = await get();
    expect(r.body.markets?.length).toBe(1);
    expect(mocks.calls).toBe(calls);
  });

  it("with nothing ever read there is nothing to serve: still the honest unavailable answer", async () => {
    mocks.mode = "throw";
    const r = await get();
    expect(r.body.markets ?? []).toEqual([]);
  });
});
