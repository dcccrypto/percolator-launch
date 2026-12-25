// @vitest-environment jsdom
/** The Lean trade page's chart is TradingView's when the build has the library, with the library's own tools; else a plain one. Its lines are per token. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { resetTradingViewLoaderForTests } from "@/lib/tv/loadLibrary";

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ addons: { ctx: { dep: {} } } }),
  useLeanAccount: () => ({ account: { positions: [] } }),
}));
vi.mock("@/components/lean/app/trade/chart/LeanPlainChart", () => ({ LeanPlainChart: () => <div data-testid="plain-chart" /> }));
vi.mock("@/hooks/useIsLargeScreen", () => ({ useIsLargeScreen: () => true }));
vi.mock("@/lib/tv/config", async (orig) => ({ ...(await orig<typeof import("@/lib/tv/config")>()), tvLibraryVersion: () => version }));
let version = "v32.2.0";

const shapes: { price: number; text: string }[] = [];
const built: Record<string, unknown>[] = [];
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
    onIntervalChanged: () => ({ subscribe: () => {}, unsubscribe: () => {} }),
    resolution: () => "15",
    symbol: () => "S",
    createShape: (point: { price: number }, o: { text: string }) => { shapes.push({ price: point.price, text: o.text }); const id = `id${shapes.length}-${alive.size}`; alive.add(id); return Promise.resolve(id); },
    getShapeById: (id: string) => { if (!alive.has(id)) throw new Error("no such drawing"); return { setPoints: () => {}, setProperties: () => {} }; },
    removeEntity: () => {},
    resetData: () => {},
  });
}

const market = (more: Partial<MarketItem> = {}): MarketItem => ({
  address: Keypair.generate().publicKey, markPrice: 34_600_000n, mint: "So11111111111111111111111111111111111111112", unitExp: -9, asset: "PENGU", displaySymbol: "1000PENGU",
  funding: { kind: "none" }, ...more,
}) as unknown as MarketItem;

const { LeanChart } = await import("@/components/lean/app/trade/LeanChart");

beforeEach(() => {
  version = "v32.2.0"; shapes.length = 0; alive.clear(); built.length = 0; localStorage.clear(); resetTradingViewLoaderForTests();
  window.TradingView = { widget: FakeWidget as never };
});
afterEach(() => { cleanup(); delete window.TradingView; vi.restoreAllMocks(); });

const wait = { timeout: 4_000 };

describe("LeanChart", () => {
  it("builds a TradingView widget with the library's own tools and saved layouts", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(built).toHaveLength(1), wait);
    const o = built[0]!;
    expect(o.library_path).toBe("/charting_library/");
    for (const own of ["left_toolbar", "header_widget", "header_indicators", "header_fullscreen_button", "header_resolutions", "header_saveload"]) expect(o.disabled_features).not.toContain(own);
    expect(o.save_load_adapter).toBeDefined();
    // symbol changes would leave the order ticket behind
    expect(o.disabled_features).toContain("header_symbol_search");
    expect(screen.queryByTestId("plain-chart")).toBeNull();
    expect(screen.getByTestId("chart-key").textContent).toContain("DEX price");
    expect(screen.getByTestId("chart-key").textContent).toContain("Mark");
  });
  it("draws the mark and the entry per token on a market that counts in 1,000", async () => {
    const it_ = market({ bySeat: true, seat: { account: { positions: [{ side: "long", size: 1_000_000n, health: { liqPrice: 20_000_000n } }] } } } as never);
    render(<LeanChart it={it_} entry={35_000_000n} />);
    await waitFor(() => expect(shapes.map((s) => s.text).sort()).toEqual(["Mark (Percolator)", "Your entry", "Your liquidation"]), wait);
    expect(Object.fromEntries(shapes.map((s) => [s.text, s.price]))).toEqual({ "Mark (Percolator)": 0.0346, "Your entry": 0.035, "Your liquidation": 0.02 });
  });
  it("no position, no entry line, even while an old entry is still handed in", async () => {
    render(<LeanChart it={market()} entry={35_000_000n} />);
    await waitFor(() => expect(shapes.length).toBeGreaterThan(0), wait);
    expect(shapes.map((s) => s.text)).toEqual(["Mark (Percolator)"]);
  });
  it("a mark the page calls not moving is labelled so on the chart too", async () => {
    render(<LeanChart it={market({ funding: { kind: "relay", dtSlots: 1_500n } } as never)} />);
    await waitFor(() => expect(shapes.map((s) => s.text)).toEqual(["Mark (not updating)"]), wait);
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
    await waitFor(() => expect(shapes.map((s) => s.text)).toEqual(["Mark (Percolator)"]), wait);
  });
  it("the feed account's price stops counting as live when the page has not read it for a while", async () => {
    const { PriceFeed } = await import("@/lib/tv/lean/provider");
    const set = vi.spyOn(PriceFeed.prototype, "set");
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // the same read, never renewed: what a hidden tab has
    const it_ = market({ tokenPrice: { price: 34_600_000n, ageSlots: 1n } } as never);
    render(<LeanChart it={it_} />);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(set).toHaveBeenLastCalledWith(0.0346);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(set).toHaveBeenLastCalledWith(null);
    vi.useRealTimers();
  });
  it("a switch to the light theme makes the chart anew, with its level lines", async () => {
    render(<LeanChart it={market()} />);
    await waitFor(() => expect(shapes.length).toBe(1), wait);
    shapes.length = 0; alive.clear();
    document.documentElement.setAttribute("data-theme", "light");
    await waitFor(() => expect(built.map((o) => o.theme)).toEqual(["dark", "light"]), wait);
    await waitFor(() => expect(shapes.map((s) => s.text)).toEqual(["Mark (Percolator)"]), wait);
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
