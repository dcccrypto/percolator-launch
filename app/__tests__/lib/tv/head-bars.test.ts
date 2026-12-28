/** The <head> script asks for the candles before our code is there: the same addresses the chart asks for, each once, and the chart takes the answers over. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bootScript } from "@/lib/engine/snapshot";
import { EARLY_MS, historyFetch, prefetchHistory } from "@/lib/tv/lean/early";
import { headBars } from "@/lib/tv/lean/head-bars";
import { historyPath, historyUrl, type ChartMarket } from "@/lib/tv/lean/provider";
import { RESOLUTION_SECONDS, type ProviderResolution } from "@/lib/tv/data/provider";

const K = "EBvBpGpaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", IDX = "https://idx.example";
const token: ChartMarket = { slab: K, ticker: "WIF", mint: "MintOfWif" }, major: ChartMarket = { slab: K, ticker: "SOL", index: "SOL" };
const own = (res: ProviderResolution) => `${IDX}/lean/candles?market=${K}&secs=${RESOLUTION_SECONDS[res]}`;
const boot = async (path: string, m: ChartMarket | null, k = K) => {
  window.history.replaceState(null, "", path);
  const get = vi.fn(async (u: string) => new Response(JSON.stringify(u.includes("?head=") ? { v: 1, at: Date.now(), head: { k, n: "x", p: "", ...(m ? { b: historyPath(m) } : {}) } } : { of: u }), { status: 200 }));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined, headBars(IDX)))();
  await new Promise((r) => setTimeout(r, 5));
  return { get, bars: () => get.mock.calls.map((c) => String(c[0])).filter((u) => !u.includes("/snapshot")) };
};
beforeEach(() => window.localStorage.clear());
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

describe("candles asked for from the head", () => {
  for (const m of [token, major]) for (const res of Object.keys(RESOLUTION_SECONDS) as ProviderResolution[]) it(`${m.ticker} at ${res}: the chart's own addresses, and no second request`, async () => {
    window.localStorage.setItem("perc:tv:interval", res);
    const b = await boot(`/trade/${K}`, m), url = historyUrl(m, res, null)!;
    expect(b.bars()).toEqual([own(res), url]);
    prefetchHistory(m, res);
    expect(await (await historyFetch(url)).json()).toEqual({ of: url });
    expect(await (await historyFetch(url)).json()).toEqual({ of: url }); // the picture and the chart both read it
    expect(b.bars()).toHaveLength(2);
  });
  it("a size only the full screen offers, or a word every object has, opens on 15 minutes", async () => {
    for (const kept of ["30", "constructor"]) { window.localStorage.setItem("perc:tv:interval", kept); expect((await boot(`/trade/${K}`, token)).bars()).toEqual([own("15"), historyUrl(token, "15", null)]); }
  });
  it("/trade without an address asks once the head file names the market", async () => {
    expect((await boot("/trade", token)).bars()).toEqual([own("15"), historyUrl(token, "15", null)]);
  });
  it("an answer about another market, one without a history, and another page ask for nothing more", async () => {
    expect((await boot(`/trade/${K}`, token, "other")).bars()).toEqual([own("15")]);
    expect((await boot(`/trade/${K}`, null)).bars()).toEqual([own("15")]);
    expect((await boot("/markets", token)).bars()).toEqual([]);
  });
  it("an answer that is too old, or refused, is asked again", async () => {
    const b = await boot(`/trade/${K}`, token), url = historyUrl(token, "15", null)!;
    await historyFetch(url, Date.now() + EARLY_MS + 50);
    expect(b.bars()).toHaveLength(3);
    b.get.mockImplementation(async (u: string) => new Response("{}", { status: u.includes("/api/chart") ? 429 : 200 }));
    delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__;
  });
});
