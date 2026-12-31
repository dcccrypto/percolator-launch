// @vitest-environment jsdom
/** The Lean trade page's chart is TradingView's when the build has the library, with the library's own tools; else a plain one. Its lines are per token. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { resetTradingViewLoaderForTests } from "@/lib/tv/loadLibrary";
import { ListReadAt } from "@/components/lean/app/displayMarks";
import { VISITOR_FILE_AGE_MS } from "@/lib/engine/snapshot";
import { SIZES } from "@/components/lean/app/trade/chart/sizes";
import { PHONE } from "@/components/lean/app/terminal/kept";

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ addons: { ctx: { dep: {} } } }),
  useLeanAccount: () => ({ wallet, account: { positions: [] } }),
}));
vi.mock("@/components/lean/app/trade/chart/LeanPlainChart", () => ({ LeanPlainChart: () => <div data-testid="plain-chart" /> }));
vi.mock("@/hooks/useIsLargeScreen", () => ({ useIsLargeScreen: () => true }));
vi.mock("@/lib/tv/config", async (orig) => ({ ...(await orig<typeof import("@/lib/tv/config")>()), tvLibraryVersion: () => version }));
const someWallet = () => ({ toBase58: () => "So11111111111111111111111111111111111111112" });
let version = "v32.2.0", wallet: object | null = someWallet();

const shapes: { price: number; text: string }[] = [];
const built: Record<string, unknown>[] = [];
/** the library tells of a size chosen in its header; the sizes it was asked for */
let picked: ((res: string) => void) | null = null;
const sizes: string[] = [];
/** the drawings the chart still has */
const alive = new Set<string>();
class FakeWidget {
  constructor(options: Record<string, unknown>) { built.push(options); }
  chartReady = () => Promise.resolve();
  applyOverrides = () => {};
  changeTheme = () => Promise.resolve();
  subscribe = () => {};
  unsubscribe = () => {};
  save = () => Promise.resolve({});
  remove = () => {};
  activeChart = () => ({
    onIntervalChanged: () => ({ subscribe: (_: unknown, f: (res: string) => void) => { picked = f; }, unsubscribe: () => {} }),
    resolution: () => "15",
    symbol: () => "S",
    createShape: (point: { price: number }, o: { text: string }) => { shapes.push({ price: point.price, text: o.text }); const id = `id${shapes.length}-${alive.size}`; alive.add(id); return Promise.resolve(id); },
    getShapeById: (id: string) => { if (!alive.has(id)) throw new Error("no such drawing"); return { setPoints: () => {}, setProperties: () => {} }; },
    removeEntity: () => {},
    resetData: () => {},
    setResolution: (res: string) => { sizes.push(res); return Promise.resolve(); },
  });
}

const market = (more: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, markPrice: 34_600_000n, mint: "So11111111111111111111111111111111111111112", unitExp: -9, asset: "PENGU", displaySymbol: "1000PENGU",
  funding: { kind: "none" }, ...more,
}) as unknown as MarketItem;

const { LeanChart } = await import("@/components/lean/app/trade/LeanChart");

beforeEach(() => {
  version = "v32.2.0"; wallet = someWallet(); shapes.length = 0; alive.clear(); built.length = 0; picked = null; localStorage.clear(); resetTradingViewLoaderForTests();
  window.TradingView = { widget: FakeWidget as never };
});
afterEach(() => { cleanup(); delete window.TradingView; vi.restoreAllMocks(); });

const wait = { timeout: 4_000 };

describe("LeanChart", () => {
  it("builds a TradingView widget with the library's own header, tools and saved layouts: no row of ours over it", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(built).toHaveLength(1), wait);
    const o = built[0]!;
    expect(o.library_path).toBe("/charting_library/");
    for (const its of ["left_toolbar", "header_widget", "header_resolutions", "header_indicators", "header_fullscreen_button", "header_saveload"]) expect(o.disabled_features).not.toContain(its);
    // the sizes themselves stand in the header, the same six as in the menu on a phone
    expect(o.enabled_features).toContain("items_favoriting"); expect((o.favorites as { intervals: string[] }).intervals).toEqual(SIZES.map((x) => x.res));
    for (const ours of ["chart-size-15m", "chart-indicators", "chart-expand"]) expect(screen.queryByTestId(ours)).toBeNull();
    expect(o.save_load_adapter).toBeDefined();
    // symbol changes would leave the order ticket behind
    expect(o.disabled_features).toContain("header_symbol_search");
    expect(screen.queryByTestId("plain-chart")).toBeNull();
    // what the header has no word for stands under the chart
    expect(screen.getByTestId("chart-foot").contains(screen.getByTestId("chart-key"))).toBe(true);
    expect(screen.getByTestId("chart-key").textContent).toContain("DEX price");
    expect(screen.getByTestId("chart-key").textContent).toContain("Mark");
    // its full screen keeps the header and the drawing tools
    expect(o.enabled_features).toEqual(expect.arrayContaining(["header_in_fullscreen_mode", "side_toolbar_in_fullscreen_mode"]));
  });
  it("on a phone the chart is alone, and the full screen has every tool of the library", async () => {
    vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === PHONE, media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(built).toHaveLength(1), wait);
    expect(built[0]!.disabled_features).toContain("header_widget"); expect(screen.queryByTestId("chart-foot")).toBeNull();
    fireEvent.click(screen.getByTestId("chart-expand"));
    await waitFor(() => expect(built).toHaveLength(2), wait);
    const full = built[1]!;
    for (const own of ["left_toolbar", "header_widget", "header_indicators", "header_resolutions", "header_saveload"]) expect(full.disabled_features).not.toContain(own);
    expect(full.save_load_adapter).toBeDefined();
    expect(full.disabled_features).toContain("header_symbol_search");
    vi.unstubAllGlobals();
  });
  it("a size chosen in the library's header stays, also one that is not among our six", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(picked).toBeTruthy(), wait); await waitFor(() => expect(screen.getByTestId("tv-chart").hasAttribute("data-ready")).toBe(true), wait);
    sizes.length = 0; act(() => picked!("30"));
    expect(localStorage.getItem("perc:tv:interval")).toBe("30"); await waitFor(() => expect(sizes).toEqual(["30"]), wait);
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
