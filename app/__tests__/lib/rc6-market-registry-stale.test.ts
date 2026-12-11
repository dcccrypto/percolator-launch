// @vitest-environment node
/**
 * RC6 #2: loadMergedMarketRows survives a rate-limited chain. The chain read only enriches the registry rows: it gets a
 * budget; a refresh that is slow / null / cut short is answered with the last good copy, never an empty list.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ LIVE: "4zopgi4NbdPbnBisYNMkWbVizGuWKHHuKYLpxXQoT5Hy", WRAPPER: "ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB", live: "ok" as "ok" | "hang" | "throw", dbFail: false, price: 1, two: false, GONE: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin" }));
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
    if (h.two) return { states: new Map([[h.LIVE, { owner: h.WRAPPER, markPriceUsd: h.price }]]), missing: new Set<string>([h.GONE]), tombstoned: new Set<string>([h.GONE]), unresolved: new Set<string>() };
    return { states: new Map([[h.LIVE, { owner: h.WRAPPER, markPriceUsd: h.price }]]), missing: new Set<string>(), tombstoned: new Set<string>(), unresolved: new Set<string>() };
  },
}));
import { loadMergedMarketRows, resetMarketRegistryCache } from "@/lib/market-registry";
import { marketRowsStaleAt } from "@/lib/market-list-state";

describe("loadMergedMarketRows under a rate-limited chain", () => {
  let now = 1_800_000_000_000;
  beforeEach(() => {
    vi.stubEnv("MARKET_ROWS_MEMO_MS", "20000");
    vi.useFakeTimers();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    resetMarketRegistryCache();
    h.live = "ok"; h.dbFail = false; h.price = 1; h.two = false;
  });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it("first load with a hung chain read: the registry rows come back after the budget, not never", async () => {
    h.live = "hang";
    const p = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(4_500);
    const rows = await p;
    expect(rows?.map((r) => r.slab_address)).toEqual([h.LIVE]);
    expect(rows?.[0].mark_price).toBeUndefined();
  });

  it("a refresh slower than 3 s is answered with the last good copy, which keeps its chain data", async () => {
    expect((await loadMergedMarketRows())?.[0].mark_price).toBe(1);
    now += 60_000;
    h.live = "hang";
    const p = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(3_200);
    expect((await p)?.[0].mark_price).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000); // the cut-short read ends later and must not replace the good copy
    now += 1_000;
    const again = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(3_200);
    expect((await again)?.[0].mark_price).toBe(1);
  });

  it("a failed registry read after a good one answers with the last good copy (it used to be null)", async () => {
    await loadMergedMarketRows();
    now += 60_000;
    h.dbFail = true;
    const rows = await loadMergedMarketRows();
    expect(rows?.length).toBe(1);
  });

  it("a thrown chain read does not fail the list", async () => {
    h.live = "throw";
    const rows = await loadMergedMarketRows();
    expect(rows?.length).toBe(1);
  });

  it("RC8.4: a list answered from the last good copy carries that copy's time; a live list carries none", async () => {
    const live = await loadMergedMarketRows();
    expect(marketRowsStaleAt(live)).toBeNull();
    const t0 = now;
    now += 60_000;
    h.live = "hang";
    const p = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(3_200);
    expect(marketRowsStaleAt(await p)).toBe(t0);
  });

  it("RC8.4: a cut-short read never lists a slab an earlier good read proved closed", async () => {
    h.two = true;
    expect((await loadMergedMarketRows())?.map((r) => r.slab_address)).toEqual([h.LIVE]); // GONE tombstoned, remembered
    now += 7 * 60 * 60 * 1000; // past the stale copy's life: only the registry rows are left
    h.live = "hang";
    const p = loadMergedMarketRows();
    await vi.advanceTimersByTimeAsync(4_500);
    expect((await p)?.map((r) => r.slab_address)).toEqual([h.LIVE]);
  });
});
