// @vitest-environment happy-dom
/** The newest bars stand in the trade page's first picture, with the time they were read, and the chart's own picture takes them over as they are */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToString } from "react-dom/server";
import { cleanup, render, screen } from "@testing-library/react";
import { BARS_MAX_AGE_MS, LINE_WAIT_MS, MAX_TOTAL_AGE_MS, bootScript } from "@/lib/engine/snapshot";
import { earlyBars } from "@/lib/engine/early-paint";
import { barsOf, histories } from "@/lib/engine/early-bars";
import { TradeFrame } from "@/components/lean/app/trade/TradeFrame";
import { ChartPicture } from "@/components/lean/app/trade/chart/ChartPicture";
import { pictureOf } from "@/lib/tv/lean/picture";

const A = "EBvBpGpaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", B = "9J2sSfqZzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz", MINT = "MintMintMintMintMintMintMintMintMintMintMint";
const candle = (n: number, o: number, h: number, l: number, c: number) => ({ timestamp: n * 900_000, open: o, high: h, low: l, close: c, volume: 1 });
const candles = [candle(1, 1, 2, 1, 2), candle(2, 2, 2, 1, 1), candle(3, 1, 3, 1, 3)], pic = pictureOf(candles)!;
const head = { k: A, n: "WIF", p: "$0.11", pts: "0.0,36.0 100.0,4.0" };
const svg = () => document.querySelector("[data-early-bars]")!, painted = () => svg().hasAttribute("data-painted"), d = () => [...svg().querySelectorAll("[data-bar]")].map((e) => e.getAttribute("d")), line = () => document.querySelector('[data-early="line"]')!.getAttribute("points");
const open = async (path: string, bars: unknown, h: unknown = { v: 1, at: Date.now(), head }) => {
  window.history.replaceState(null, "", path); const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn((u: string) => { asked.push(u); const j = u.includes("?bars=") ? bars : u.includes("?head=") ? h : null; return j instanceof Promise ? j : Promise.resolve({ ok: j !== null, json: async () => j }); }));
  new Function(bootScript(undefined))(); document.body.innerHTML = renderToString(<TradeFrame />); await vi.advanceTimersByTimeAsync(200); return asked;
};
beforeEach(() => { vi.useFakeTimers({ now: new Date(2027, 0, 1, 14, 32) }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

describe("the first picture", () => {
  it("draws the bars and says when they were read, by this device's clock", async () => {
    const asked = await open(`/trade/${A}`, { v: 1, at: Date.now() - 120_000, k: A, kind: "dex", pic });
    expect(asked).toContain(`/api/lean/snapshot?bars=${A}`); expect(painted()).toBe(true); expect(d()).toEqual([pic.wu, pic.wd, pic.bu, pic.bd]);
    expect(document.querySelector("[data-early-asof]")!.textContent).toBe("Pool price from CoinGecko, read at 14:30. ");
  });
  it("also where the price is too old to be written", async () => {
    await open(`/trade/${A}`, { v: 1, at: Date.now(), k: A, kind: "index", pic }, { v: 1, at: Date.now() - MAX_TOTAL_AGE_MS, head });
    expect(painted()).toBe(true); expect(document.querySelector('[data-early="p"]')!.textContent).toBe(""); expect(document.querySelector("[data-early-asof]")!.textContent).toMatch(/^Index price, read at 14:32/);
  });
  it.each([["bars read too long ago", () => ({ v: 1, at: Date.now() - BARS_MAX_AGE_MS, k: A, kind: "dex", pic })], ["another market's", () => ({ v: 1, at: Date.now(), k: B, kind: "dex", pic })], ["none", () => ({ v: 1, at: Date.now(), k: A })], ["no answer", () => null]])("%s: nothing is drawn, and our own line stands as before", async (_n, bars) => {
    await open(`/trade/${A}`, bars()); await vi.advanceTimersByTimeAsync(3_000);
    expect(painted()).toBe(false); expect(d()).toEqual(["", "", "", ""]); expect(document.querySelector("[data-early-asof]")!.textContent).toBe(""); expect(line()).toBe(head.pts);
  });
  it("price and name never wait for the bars; our own line waits a moment, so that it does not turn into bars", async () => {
    await open(`/trade/${A}`, new Promise(() => {})); expect(document.querySelector('[data-early="p"]')!.textContent).toBe("$0.11"); expect(line()).toBe("");
    await vi.advanceTimersByTimeAsync(LINE_WAIT_MS); expect(line()).toBe(head.pts);
  });
  it("/trade without an address: only the bars of the market it opens on", async () => {
    await open("/trade", { v: 1, at: Date.now(), k: A, kind: "dex", pic }); expect(painted()).toBe(true);
    delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; await open("/trade", { v: 1, at: Date.now(), k: B, kind: "dex", pic }); expect(painted()).toBe(false);
  });
});

describe("the chart's own picture", () => {
  const paths = () => [...screen.getByTestId("chart-picture").querySelectorAll("path")].slice(1).map((e) => e.getAttribute("d"));
  const answer = (list: unknown[]) => vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ candles: list, poolAddress: "P" }), { headers: { "content-type": "application/json" } })));
  it("starts with the same bars and words, keeps them for the same answer, and gives way to a newer bar", async () => {
    await open(`/trade/${A}`, { v: 1, at: Date.now(), k: A, kind: "dex", pic }); answer(candles);
    render(<ChartPicture mint="M1" slab={A} />); expect(paths()).toEqual([pic.wu, pic.wd, pic.bu, pic.bd]); expect(screen.getByTestId("chart-picture").textContent).toBe("Pool price from CoinGecko, read at 14:32. The chart is loading.");
    await vi.advanceTimersByTimeAsync(100); expect(paths()).toEqual([pic.wu, pic.wd, pic.bu, pic.bd]); cleanup();
    const more = [...candles, candle(4, 3, 4, 3, 4)], next = pictureOf(more)!; answer(more); render(<ChartPicture mint="M2" slab={A} />);
    await vi.waitFor(() => expect(paths()).toEqual([next.wu, next.wd, next.bu, next.bd])); expect(screen.getByTestId("chart-picture").textContent).toBe("The chart is loading.");
  });
  it("another market, and bars that have got too old meanwhile, start empty", async () => {
    await open(`/trade/${A}`, { v: 1, at: Date.now(), k: A, kind: "dex", pic }); answer([]);
    expect(earlyBars(B)).toBeNull(); expect(earlyBars()!.pic).toBe(pic); render(<ChartPicture mint="M3" slab={B} />); expect(screen.getByTestId("chart-picture").getAttribute("data-bars")).toBe("0");
    await vi.advanceTimersByTimeAsync(BARS_MAX_AGE_MS); expect(earlyBars(A)).toBeNull();
  });
});

describe("the server's side", () => {
  const url = (p: string) => `https://site.test${p}`, from = (path: string) => [path, 2.5] as [string, number], serve = (j: unknown, ok = true) => { const f = vi.fn(async (_: string) => ({ ok, json: async () => j })); vi.stubGlobal("fetch", f); return f; };
  const market = (o: object) => ({ address: { toBase58: () => A }, asset: "WIF", mint: MINT, unitExp: -6, markPrice: 2_500_000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n }, nowSlot: 1n, funding: { kind: "none" }, ...o }) as never;
  it("asks for the very history the chart asks for", () => {
    expect(histories([market({})])[A]![0]).toBe(`/api/chart/${MINT}?timeframe=minute&aggregate=15&limit=1000`); expect(histories([market({ mint: undefined, asset: "BTC" })])[A]![0]).toBe("/api/lean/candles/BTC?timeframe=minute&aggregate=15"); expect(histories([market({ mint: undefined, asset: "NONE" })])).toEqual({});
  });
  it("gives the drawing of that answer with that answer's own age", async () => {
    const f = serve({ at: Date.now() - 50_000, candles }); expect(await barsOf("k1", from("/api/chart/x"), true, url)).toEqual({ at: Date.now() - 50_000, kind: "dex", pic }); expect(f.mock.calls[0]![0]).toBe("https://site.test/api/chart/x");
    await barsOf("k1", from("/api/chart/x"), true, url); expect(f).toHaveBeenCalledTimes(1);
  });
  it.each([["an answer that does not say its age", { candles }], ["no bars", { at: 1, candles: [] }], ["bars of another unit", { at: Date.now(), candles: [candle(1, 1000, 1000, 1000, 1000)] }], ["nonsense", { at: Date.now(), candles: "x" }]])("%s: none", async (n, j) => { serve(j); expect(await barsOf(n, from("/api/chart/x"), true, url)).toBeNull(); });
  it("the source is silent: the last good bars with their own time, until they are too old", async () => {
    const at = Date.now(); serve({ at, candles }); await barsOf("k2", from("/api/chart/x"), true, url); serve(null, false);
    await vi.advanceTimersByTimeAsync(60_000); expect((await barsOf("k2", from("/api/chart/x"), true, url))!.at).toBe(at); await vi.advanceTimersByTimeAsync(BARS_MAX_AGE_MS); expect(await barsOf("k2", from("/api/chart/x"), true, url)).toBeNull();
  });
  it("is small", () => { const many = pictureOf(Array.from({ length: 1000 }, (_, i) => candle(i + 1, 1 + Math.sin(i) / 3, 1.5 + Math.sin(i) / 3, 0.5 + Math.cos(i) / 3, 1 + Math.cos(i) / 3)))!; expect(many.n).toBe(90); expect(JSON.stringify(many).length).toBeLessThan(6_000); });
});
