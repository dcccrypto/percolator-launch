// @vitest-environment node
/**
 * RC9 (council r2 #6, trader PoC): a cold instance whose chain read is cut short marks its list, and what the late read
 * proves closed is dropped from the NEXT list. RC6 #2: loadMergedMarketRows survives a rate-limited chain. The chain read only enriches the registry rows: it gets a
 * budget; a refresh that is slow / null / cut short is answered with the last good copy, never an empty list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ LIVE: "4zopgi4NbdPbnBisYNMkWbVizGuWKHHuKYLpxXQoT5Hy", WRAPPER: "ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB", live: "ok" as "ok" | "hang" | "throw" | "late", dbFail: false, price: 1, two: false, GONE: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }));
vi.mock("@sentry/nextjs", () => ({ captureMessage: vi.fn(), captureException: vi.fn() }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ network: "devnet", programId: h.WRAPPER }) }));
vi.mock("@/lib/supabase", () => ({
  getServerNetwork: () => "devnet",
  getServiceClient: () => {
    const chain: Record<string, unknown> = {};
    for (const k of ["from", "select", "eq", "not"]) chain[k] = () => chain;
    chain.or = async () => (h.dbFail ? { data: null, error: { message: "boom" } } : { data: h.two ? [{ slab_address: h.LIVE, symbol: "X" }, { slab_address: h.GONE, symbol: "Y" }] : [{ slab_address: h.LIVE, symbol: "X" }], error: null });
    return chain;
  },
}));
vi.mock("@/lib/live-market-state", () => ({
  readLiveMarketStateResolutions: async () => {
    if (h.live === "hang") return new Promise(() => {});
    if (h.live === "throw") throw new Error("429");
    if (h.live === "late") { await new Promise((r) => setTimeout(r, 6_000)); return { states: new Map([[h.LIVE, { owner: h.WRAPPER, markPriceUsd: h.price }]]), missing: new Set<string>([h.GONE]), tombstoned: new Set<string>([h.GONE]), unresolved: new Set<string>() }; }
    if (h.two) return { states: new Map([[h.LIVE, { owner: h.WRAPPER, markPriceUsd: h.price }]]), missing: new Set<string>([h.GONE]), tombstoned: new Set<string>([h.GONE]), unresolved: new Set<string>() };
    return { states: new Map([[h.LIVE, { owner: h.WRAPPER, markPriceUsd: h.price }]]), missing: new Set<string>(), tombstoned: new Set<string>(), unresolved: new Set<string>() };
  },
}));
import { loadMergedMarketRows, resetMarketRegistryCache } from "@/lib/market-registry";
import { DISCOVERY_MEMO_MAX, createLruMemo, discoveryMemoKey, marketRowsStaleAt } from "@/lib/market-list-state";

describe("cold instance + cut-short chain read", () => {
  let now = 1_800_000_000_000;
  beforeEach(() => { vi.stubEnv("MARKET_ROWS_MEMO_MS", "20000"); vi.useFakeTimers(); vi.spyOn(Date, "now").mockImplementation(() => now); resetMarketRegistryCache(); h.live = "ok"; h.dbFail = false; h.two = false; });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("rows served with no chain data carry a stale marker (the first list cannot know a slab closed)", async () => {
    h.two = true; h.live = "hang";
    const p = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(4_500);
    const rows = await p;
    expect(rows?.length).toBe(2);
    expect(marketRowsStaleAt(rows)).not.toBeNull();
  });

  it("the late read proves GONE closed: the next list leaves it out", async () => {
    h.two = true; h.live = "late";
    const p = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(4_500); // budget: cut short, first list is marked
    const first = await p;
    expect(marketRowsStaleAt(first)).not.toBeNull();
    expect(first?.map((r) => r.slab_address)).toContain(h.GONE);
    await vi.advanceTimersByTimeAsync(2_000); // the read answers at 6 s
    now += 25_000; // memo expired
    h.live = "hang";
    const p2 = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(4_500);
    const second = await p2;
    expect(second?.map((r) => r.slab_address)).not.toContain(h.GONE);
    expect(second?.map((r) => r.slab_address)).toContain(h.LIVE);
  });
});

describe("discovery memo bounds (LRU + sane keys)", () => {
  it("LRU: never above max, recently used survives, oldest goes", () => {
    const m = createLruMemo<number>(3);
    m.set("a", 1); m.set("b", 2); m.set("c", 3);
    m.get("a");
    m.set("d", 4);
    expect(m.size).toBe(3);
    expect(m.get("b")).toBeUndefined();
    expect(m.get("a")).toBe(1);
    for (let i = 0; i < 100; i++) m.set(`k${i}`, i);
    expect(m.size).toBe(3);
  });
  it("key: normalised case/whitespace; junk program ids and long queries are not memoised", () => {
    expect(discoveryMemoKey(null, "  SOL ")).toBe("|sol");
    expect(discoveryMemoKey(null, "sol")).toBe("|sol");
    expect(discoveryMemoKey("not base58!!", "x")).toBeNull();
    expect(discoveryMemoKey(null, "x".repeat(65))).toBeNull();
    expect(DISCOVERY_MEMO_MAX).toBeLessThanOrEqual(32);
  });
});
