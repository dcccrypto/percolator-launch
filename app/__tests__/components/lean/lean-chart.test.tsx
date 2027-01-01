// @vitest-environment jsdom
/** The Lean trade page's chart is TradingView's when the build has the library, with the library's own tools; else a plain one. Its lines are per token. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { resetTradingViewLoaderForTests } from "@/lib/tv/loadLibrary";
import { ListReadAt } from "@/components/lean/app/displayMarks";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ addons: { ctx: { dep: {} } } }),
  useLeanAccount: () => ({ wallet, account: { positions: [] } }),
}));
vi.mock("@/components/lean/app/trade/chart/LeanPlainChart", () => ({ LeanPlainChart: ({ onStands }: { onStands?(): void }) => { useEffect(() => { plainBuilt++; onStands?.(); }, []); return <div data-testid="plain-chart" />; } })); // eslint-disable-line react-hooks/exhaustive-deps
vi.mock("@/hooks/useIsLargeScreen", () => ({ useIsLargeScreen: () => true }));
vi.mock("@/lib/tv/config", async (orig) => ({ ...(await orig<typeof import("@/lib/tv/config")>()), tvLibraryVersion: () => version }));
const someWallet = () => ({ toBase58: () => "So11111111111111111111111111111111111111112" });
/** the early library files, as lib/tv/ahead.ts tells of it */
let here: (ms: number) => Promise<void> = () => Promise.resolve(), plainBuilt = 0;
vi.mock("@/lib/tv/ahead", () => ({ fetchLibraryAhead: () => {}, libraryForThisVisit: () => {}, libraryHere: (ms: number) => here(ms) }));
/** a part of TradingView's panel throws */
let panelBroken = false;
vi.mock("@/components/lean/app/trade/chart/ChartBar", async (orig) => { const real = await orig<typeof import("@/components/lean/app/trade/chart/ChartBar")>(), Bar = real.ChartBar; return { ...real, ChartBar: (p: React.ComponentProps<typeof Bar>) => { if (panelBroken) throw new Error("broken"); return <Bar {...p} />; } }; });
let version = "v32.2.0", wallet: object | null = someWallet();

const shapes: { price: number; text: string }[] = [];
const built: Record<string, unknown>[] = [];
/** the drawings the chart still has */
const alive = new Set<string>();
let whenReady: Promise<void> = Promise.resolve();
class FakeWidget {
  constructor(options: Record<string, unknown>) { built.push(options); }
  chartReady = () => whenReady;
  applyOverrides = () => {};
  changeTheme = () => Promise.resolve();
  subscribe = () => {};
  unsubscribe = () => {};
  save = () => Promise.resolve({});
  end() {}
  remove = () => this.end();
  activeChart = () => ({
    onIntervalChanged: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
    resolution: () => "15",
    symbol: () => "S",
    createShape: (point: { price: number }, o: { text: string }) => { shapes.push({ price: point.price, text: o.text }); const id = `id${shapes.length}-${alive.size}`; alive.add(id); return Promise.resolve(id); },
    getShapeById: (id: string) => { if (!alive.has(id)) throw new Error("no such drawing"); return { setPoints: () => {}, setProperties: () => {} }; },
    removeEntity: () => {},
    resetData: () => {},
    setResolution: () => Promise.resolve(),
  });
}

const market = (more: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, markPrice: 34_600_000n, mint: "So11111111111111111111111111111111111111112", unitExp: -9, asset: "PENGU", displaySymbol: "1000PENGU",
  funding: { kind: "none" }, ...more,
}) as unknown as MarketItem;

const { LeanChart } = await import("@/components/lean/app/trade/LeanChart");

beforeEach(() => {
  here = () => Promise.resolve(); plainBuilt = 0; panelBroken = false; whenReady = Promise.resolve(); version = "v32.2.0"; wallet = someWallet(); shapes.length = 0; alive.clear(); built.length = 0; localStorage.clear(); resetTradingViewLoaderForTests();
  window.TradingView = { widget: FakeWidget as never };
});
afterEach(() => { cleanup(); delete window.TradingView; vi.restoreAllMocks(); });

const wait = { timeout: 4_000 };

describe("LeanChart", () => {
  it("an order sheet over a chart that does not stand yet: the picture stays, the half-made one is taken away; it is built when the sheet shuts, and one that stands is left alone", async () => {
    const { orderSheet } = await import("@/lib/chart-first"), removed = vi.spyOn(FakeWidget.prototype as never as { end(): void }, "end");
    let stand = () => {}; whenReady = new Promise<void>((r) => { stand = r; });
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(built).toHaveLength(1), wait);
    let shut = () => {}; act(() => { shut = orderSheet(); });
    expect(screen.getByTestId("chart-skeleton")).toBeDefined();
    expect(removed).toHaveBeenCalledTimes(1);
    stand(); await new Promise((r) => setTimeout(r, 50));
    expect(built).toHaveLength(1);
    act(() => shut());
    await waitFor(() => expect(built).toHaveLength(2), wait);
    await waitFor(() => expect(document.querySelector("[data-testid=tv-chart][data-ready]")).not.toBeNull(), wait);
    act(() => { shut = orderSheet(); });
    expect(screen.queryByTestId("chart-skeleton")).toBeNull();
    act(() => shut());
    expect([built.length, removed.mock.calls.length]).toEqual([2, 1]);
  });

  it("the chart begins when the early library files are here; the wait and the chart share one limit", async () => {
    let come = () => {}, asked = 0; here = (ms) => { asked = ms; return new Promise((r) => { come = r; }); };
    const limits = vi.spyOn(globalThis, "setTimeout");
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(asked).toBe(15_000), wait);
    await new Promise((r) => setTimeout(r, 300));
    expect(built).toHaveLength(0);
    whenReady = new Promise(() => {}); come();
    await waitFor(() => expect(built).toHaveLength(1), wait);
    const left = limits.mock.calls.map((c) => c[1] ?? 0).filter((ms) => ms > 14_000);
    expect(left).toHaveLength(1);
    expect(left[0]).toBeLessThanOrEqual(14_705);
  });

  it("TradingView's panel broke and the plain chart stands in for it: an order sheet leaves it alone", async () => {
    const { orderSheet } = await import("@/lib/chart-first"); vi.spyOn(console, "error").mockImplementation(() => {});
    panelBroken = true;
    render(<LeanChart it={market()} />);
    await screen.findByTestId("plain-chart", {}, wait);
    let shut = () => {}; act(() => { shut = orderSheet(); });
    expect(screen.queryByTestId("plain-chart")).not.toBeNull();
    act(() => shut());
    expect(plainBuilt).toBe(1);
  });

  it("builds a TradingView widget with the library's own tools and saved layouts", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(built).toHaveLength(1), wait);
    const o = built[0]!;
    expect(o.library_path).toBe("/charting_library/");
    // on the page the drawing tools open from the edge, and bar sizes, indicators and full screen are the page's own row over the chart
    expect(o.disabled_features).not.toContain("left_toolbar");
    for (const own of ["chart-size-1m", "chart-size-15m", "chart-size-1D", "chart-indicators", "chart-expand"]) expect(screen.getByTestId(own)).toBeDefined();
    expect(o.save_load_adapter).toBeDefined();
    // symbol changes would leave the order ticket behind
    expect(o.disabled_features).toContain("header_symbol_search");
    expect(screen.queryByTestId("plain-chart")).toBeNull();
    expect(screen.getByTestId("chart-key").textContent).toContain("DEX price");
    expect(screen.getByTestId("chart-key").textContent).toContain("Mark");
    // the full screen has every tool of the library
    fireEvent.click(screen.getByTestId("chart-expand"));
    await waitFor(() => expect(built).toHaveLength(2), wait);
    const full = built[1]!;
    for (const own of ["left_toolbar", "header_widget", "header_indicators", "header_resolutions", "header_saveload"]) expect(full.disabled_features).not.toContain(own);
    expect(full.save_load_adapter).toBeDefined();
    expect(full.disabled_features).toContain("header_symbol_search");
  });
  it("draws the mark and the entry per token on a market that counts in 1,000", async () => {
    const it_ = market({ bySeat: true, seat: { account: { positions: [{ side: "long", size: 1_000_000n, health: { liqPrice: 20_000_000n } }] } } } as never);
    render(<LeanChart it={it_} entry={35_000_000n} />);
    await waitFor(() => expect(shapes.map((s) => s.text).sort()).toEqual(["", "Your entry", "Your liquidation"]), wait);
    expect(Object.fromEntries(shapes.map((s) => [s.text, s.price]))).toEqual({ "": 0.0346, "Your entry": 0.035, "Your liquidation": 0.02 });
  });
  it("no position, no entry line, even while an old entry is still handed in", async () => {
    render(<LeanChart it={market()} entry={35_000_000n} />);
    await waitFor(() => expect(shapes.length).toBeGreaterThan(0), wait);
    expect(shapes.map((s) => s.text)).toEqual([""]);
  });
  it("a mark the page calls not moving is said over the chart, and no words lie over the candles", async () => {
    render(<LeanChart it={market({ funding: { kind: "relay", dtSlots: 1_500n } } as never)} />);
    await waitFor(() => expect(shapes.map((s) => s.text)).toEqual([""]), wait);
    expect(screen.getByTestId("chart-mark-still").textContent).toBe("not moving");
  });
  it("a flagged look-alike keeps its mint in the chart's title", async () => {
    render(<LeanChart it={market({ asset: "PENGU (Fake)" } as never)} />);
    await waitFor(() => expect(built).toHaveLength(1), wait);
    const info = await (built[0]!.datafeed as { resolveSymbol(n: string, ok: (s: { description: string }) => void, no: (e: string) => void): void });
    const got = await new Promise<{ description: string }>((ok, no) => info.resolveSymbol("x", ok, no));
    expect(got.description).toContain("PENGU (Fake) ·");
  });
  it("a line the chart lost is drawn again", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(shapes.length).toBe(1), wait);
    shapes.length = 0; alive.clear();
    await waitFor(() => expect(shapes.map((s) => s.text)).toEqual([""]), wait);
  });
  describe("a price from the page's list is live only while the read behind it is young", () => {
    const seen = async (readAt: () => number | null, more: object = {}) => {
      const { PriceFeed } = await import("@/lib/tv/lean/provider");
      const set = vi.spyOn(PriceFeed.prototype, "set");
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const r = render(<ListReadAt.Provider value={readAt}><LeanChart it={market({ tokenPrice: { price: 34_600_000n, ageSlots: 1n }, ...more } as never)} /></ListReadAt.Provider>);
      await vi.advanceTimersByTimeAsync(10_000);
      return { set, r };
    };
    afterEach(() => { vi.useRealTimers(); });
    it("the same read, never renewed (a hidden tab): it stops counting; a new read counts again, also with the same price", async () => {
      let at = Date.now(); const { set } = await seen(() => at);
      expect(set).toHaveBeenLastCalledWith(0.0346);
      await vi.advanceTimersByTimeAsync(60_000); expect(set).toHaveBeenLastCalledWith(null);
      at = Date.now(); await vi.advanceTimersByTimeAsync(3_000); expect(set).toHaveBeenLastCalledWith(0.0346);
    });
    it("a list from the page before, read minutes ago or at a time not known, is never the price now", async () => {
      for (const readAt of [() => null, () => Date.now() - 200_000]) { const { set, r } = await seen(readAt); expect(set).toHaveBeenLastCalledWith(null); expect(set).not.toHaveBeenCalledWith(0.0346); r.unmount(); vi.restoreAllMocks(); vi.useRealTimers(); }
    });
    it("a visitor's list may be as old as its file on top; a wallet's may not", async () => {
      const old = VISITOR_FILE_AGE_MS + 5_000;
      wallet = null; const a = await seen(() => Date.now() - old); expect(a.set).toHaveBeenLastCalledWith(0.0346); a.r.unmount(); vi.restoreAllMocks(); vi.useRealTimers();
      wallet = someWallet(); const b = await seen(() => Date.now() - Math.max(old, 50_000)); expect(b.set).toHaveBeenLastCalledWith(null);
    });
    it("a market drawn from its own mark starts no candle from a list whose age is not known, and does once the list is read", async () => {
      let at: number | null = null; const readAt = () => at, own = { mint: null, asset: "HAIR" };
      const { set, r } = await seen(readAt, own); expect(set).not.toHaveBeenCalledWith(0.0346);
      at = Date.now(); r.rerender(<ListReadAt.Provider value={readAt}><LeanChart it={market({ ...own } as never)} /></ListReadAt.Provider>);
      await vi.advanceTimersByTimeAsync(100); expect(set).toHaveBeenCalledWith(0.0346);
    });
  });
  it("a switch to the light theme makes the chart anew, with its level lines", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(shapes.length).toBe(1), wait);
    shapes.length = 0; alive.clear();
    document.documentElement.setAttribute("data-theme", "light");
    await waitFor(() => expect(built.map((o) => o.theme)).toEqual(["dark", "light"]), wait);
    await waitFor(() => expect(shapes.map((s) => s.text)).toEqual([""]), wait);
    document.documentElement.removeAttribute("data-theme");
  });
  it("without the library the plain chart is shown", async () => {
    version = "";
    render(<LeanChart it={market()} />);
    expect(await screen.findByTestId("plain-chart", {}, wait)).toBeDefined();
    expect(built).toHaveLength(0);
  });
  it("a library that fails to load falls back to the plain chart", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    delete window.TradingView;
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(document.querySelector("script[data-tv-loader]")).not.toBeNull(), wait);
    (document.querySelector("script[data-tv-loader]") as HTMLScriptElement).onerror!(new Event("error"));
    expect(await screen.findByTestId("plain-chart", {}, wait)).toBeDefined();
  });
});
