import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLY_MS, historyFetch, prefetchHistory } from "@/lib/tv/lean/early";
import type { ChartMarket } from "@/lib/tv/lean/provider";

const m = (mint: string): ChartMarket => ({ slab: "S", ticker: "T", mint });
const URL_15 = (mint: string) => `/api/chart/${mint}?timeframe=minute&aggregate=15&limit=1000`;
const stub = (answers: Array<Response | Error>) => {
  const f = vi.fn(async () => { const a = answers.shift()!; if (a instanceof Error) throw a; return a; });
  vi.stubGlobal("fetch", f);
  return f;
};
const ok = (n: number) => new Response(JSON.stringify({ n }), { status: 200 });

afterEach(() => vi.unstubAllGlobals());

describe("history read ahead of the chart", () => {
  it("the chart takes the answer asked for, and no second request is made", async () => {
    const f = stub([ok(1)]);
    prefetchHistory(m("A"), "15");
    prefetchHistory(m("A"), "15");
    expect(await (await historyFetch(URL_15("A"))).json()).toEqual({ n: 1 });
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("the chart and the bar above it, asking at the same time, make one request between them", async () => {
    const f = stub([ok(1)]);
    const both = await Promise.all([historyFetch(URL_15("B")), historyFetch(URL_15("B"))]);
    expect(await Promise.all(both.map((r) => r.json()))).toEqual([{ n: 1 }, { n: 1 }]);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("an empty answer the server says not to keep is not kept here either", async () => {
    const empty = new Response(JSON.stringify({ candles: [] }), { status: 200, headers: { "cache-control": "no-store" } });
    const f = stub([empty, ok(2)]);
    await (await historyFetch(URL_15("F"))).json();
    expect(await (await historyFetch(URL_15("F"))).json()).toEqual({ n: 2 });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("an old answer is not used", async () => {
    const f = stub([ok(1), ok(2)]);
    prefetchHistory(m("C"), "15", 1_000);
    expect(await (await historyFetch(URL_15("C"), 1_000 + EARLY_MS)).json()).toEqual({ n: 2 });
    expect(f).toHaveBeenCalledTimes(2);
  });
  it("a refused or failed read ahead is asked again", async () => {
    const f = stub([new Response("", { status: 429 }), ok(2), new Error("offline"), ok(4)]);
    prefetchHistory(m("D"), "15");
    expect((await historyFetch(URL_15("D"))).status).toBe(200);
    prefetchHistory(m("E"), "15");
    expect(await (await historyFetch(URL_15("E"))).json()).toEqual({ n: 4 });
    expect(f).toHaveBeenCalledTimes(4);
  });
});
