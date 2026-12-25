// @vitest-environment happy-dom
/** what the leaves draw: nothing new without a stream, the live price with the mark beside it while it is live, the mark with its age when it is not; and the chart's own line */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { Keypair } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
vi.mock("@/hooks/lean/useIndexStats", () => ({ useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
import { LiveHeadline, LivePnl, LivePx } from "@/components/lean/app/trade/LiveMark";
import { MarketRow } from "@/components/lean/app/shared";
import { liveKeyFor, livePriceOf, watchLive } from "@/hooks/useLiveMark";
import { __resetLiveClientForTest } from "@/lib/live/client";
import { getLiveWsUrl } from "@/lib/price-ws-url";
import { priceWsConnectSrc } from "@/lib/price-ws-csp";

class WS { static all: WS[] = []; onopen?: () => void; onclose?: () => void; onmessage?: (e: { data: string }) => void; constructor(public url: string) { WS.all.push(this); } send() {} close() {} }
class IO { constructor(private f: (e: unknown[]) => void) {} observe(target: Element) { this.f([{ isIntersecting: true, target }]); } unobserve() {} disconnect() {} }
const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", U = 1_000_000n;
const item = (o: object = {}) => ({ address: Keypair.generate().publicKey, label: "BTC", asset: "BTC", markPrice: 100n * U, status: 0, riskCfg: Keypair.generate().publicKey, nowSlot: 1_000n, oracle: { dtSlots: 0n, maxStalenessSlots: 999n }, ...o }) as unknown as MarketItem;
const token = (o: object = {}) => item({ mint: MINT, asset: "1000BONK", unitExp: -9, ...o });
const go = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const px = (key: string, p: number) => act(async () => { WS.all.at(-1)!.onmessage!({ data: JSON.stringify({ t: "px", d: [[key, p, 5, "x"]] }) }); await vi.advanceTimersByTimeAsync(150); });
const open = () => act(async () => { WS.all.at(-1)!.onopen!(); });
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
beforeEach(() => { vi.useFakeTimers(); WS.all = []; __resetLiveClientForTest(); vi.stubGlobal("WebSocket", WS); vi.stubGlobal("IntersectionObserver", IO); vi.stubEnv("LIVE_PRICE_WS_URL", "wss://live.test/x"); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("no address in the build: nothing changes", () => {
  for (const v of [undefined, "", "  ", "http://x.test", "ws://evil.test", "nonsense"]) it(`LIVE_PRICE_WS_URL ${JSON.stringify(v)}: the same markup as before, no socket, no request, no timer, no CSP entry`, async () => {
    vi.stubEnv("LIVE_PRICE_WS_URL", v); const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); const old = item({ oracle: { dtSlots: 9_999n } });
    expect(getLiveWsUrl()).toBe(""); expect(priceWsConnectSrc(getLiveWsUrl())).toBe(""); expect(liveKeyFor(old)).toBeNull();
    expect(renderToStaticMarkup(<LiveHeadline it={old} />)).toBe('<span data-testid="lean-mark" title="Mark price: what positions are valued at" class="text-base font-bold tabular-nums text-[var(--text)] md:text-2xl" style="font-family:var(--font-mono)">$100.00</span>');
    expect(renderToStaticMarkup(<LivePx it={old} named>$100.00</LivePx>)).toBe("$100.00"); expect(renderToStaticMarkup(<LivePnl it={old} side="long" size={U} entry={U} />)).toBe("");
    const r = render(<><LiveHeadline it={old} /><LivePx it={old}>$100.00</LivePx><LivePnl it={old} side="long" size={U} entry={U} /></>), html = r.container.innerHTML; await go(60_000);
    expect(r.container.innerHTML).toBe(html); expect(WS.all).toHaveLength(0); expect(fetch).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0);
  });
  it("set: the CSP allows exactly that address", () => { expect(priceWsConnectSrc(getLiveWsUrl())).toBe("wss://live.test https://live.test "); });
});

describe("live, and not live", () => {
  it("the live price with the mark named beside it; the moment it stops, the mark alone, and its age once over 10 s", async () => {
    const it0 = token(); render(<><LiveHeadline it={it0} /><p data-testid="row"><LivePx it={it0} named>$100.00</LivePx></p><LivePnl it={it0} side="short" size={2n * U} entry={110n * U} /></>); await go(700); await open();
    expect(text("lean-mark")).toBe("$100.00"); expect(text("lean-live-price")).toBeNull();
    await px(`mint:${MINT}@3`, 104.5); expect(text("lean-live-price")).toBe("$104.5000"); expect(text("lean-mark")).toBe("$100.00"); expect(text("row")).toBe("$104.5000mark $100.00"); expect(text("lean-live-pnl")).toBe("PnL at live price, now$11.00 (+5.00%)");
    await go(1_500); // no sign of life
    expect(text("lean-live-price")).toBeNull(); expect(text("lean-live-pnl")).toBeNull(); expect(text("lean-mark")).toBe("$100.00"); expect(text("row")).toBe("$100.00"); expect(text("lean-mark-age")).toBe("mark");
    await go(15_000); expect(text("lean-mark-age")).toMatch(/^mark · 1\d s old$/); expect(text("row")).toMatch(/^\$100\.001\d s old$/);
  });
  it("a read that was old when it came says so at once; a new read starts again", async () => {
    const r = render(<LiveHeadline it={token({ oracle: { dtSlots: 450n } })} />); expect(text("lean-mark-age")).toBe("mark · 3 min old"); r.rerender(<LiveHeadline it={token()} />); expect(text("lean-mark-age")).toBe("mark");
  });
  it("a market row writes the live price in the unit its mark had", async () => {
    render(<MarketRow it={token({ funding: { kind: "none", rule: "" }, limitsInput: null, limits: null, position: null })} name="1000BONK" compact />); const cell = () => document.querySelector("[data-live]")!.textContent!, mark = cell(); await go(700); await open(); await px(`mint:${MINT}@3`, 104);
    expect(document.querySelector("[data-live]")!.getAttribute("data-live")).toBe("1"); expect(Number(cell().slice(1)) / Number(mark.slice(1))).toBeCloseTo(1.04, 3);
  });
  it("a dropped socket takes the live price away at once", async () => { render(<LiveHeadline it={item()} />); await open(); await px("BTC", 101); expect(text("lean-live-price")).toBe("$101.0000"); await act(async () => { WS.all[0]!.onclose!(); }); await go(150); expect(text("lean-live-price")).toBeNull(); });
  it("no known entry or size: no live PnL", async () => { render(<><LivePnl it={item()} side="long" size={null} entry={U} /><LivePnl it={item()} side="long" size={U} entry={null} /></>); await go(700); expect(WS.all).toHaveLength(0); });
  it("a row that nobody looks at asks for nothing", async () => { vi.stubGlobal("IntersectionObserver", class { observe() {} unobserve() {} disconnect() {} }); render(<LivePx it={token()}>$1</LivePx>); await go(5_000); expect(WS.all).toHaveLength(0); });
});

describe("which market, and which price", () => {
  it("only a market that trades, in a unit that is known", () => {
    expect([liveKeyFor(item()), liveKeyFor(token()), liveKeyFor(token({ unitExp: -6 })), liveKeyFor(token({ unitExp: -12 }))]).toEqual(["BTC", `mint:${MINT}@3`, `mint:${MINT}`, `mint:${MINT}@6`]);
    for (const x of [item({ halted: true }), item({ status: 2 }), item({ riskCfg: null }), item({ asset: "DOGE" }), token({ unitExp: undefined }), token({ unitExp: -7 })]) expect(liveKeyFor(x)).toBeNull();
  });
  it("a price that cannot be this market's is not shown", () => {
    const s = (price: number) => ({ status: "live" as const, price, ageSec: null, src: "x" });
    expect([livePriceOf("BTC", s(104), 100), livePriceOf("BTC", s(106), 100), livePriceOf("mint:x", s(190), 100), livePriceOf("mint:x", s(200), 100), livePriceOf("mint:x", s(50), 100), livePriceOf("BTC", s(1), 0)]).toEqual([104, null, 190, null, null, null]);
    expect(livePriceOf("BTC", { ...s(100), status: "stale", ageSec: 2 }, 100)).toBeNull();
  });
});

describe("the chart's line (review of #4139, finding 2)", () => {
  it("is taken off when the stream stops, and judged against the mark of now, not of when the page opened", async () => {
    let mark = 100; const got: (number | null)[] = [], off = watchLive(`mint:${MINT}@3`, () => mark, (v) => got.push(v)); await open();
    await px(`mint:${MINT}@3`, 101); expect(got.at(-1)).toBe(101); await go(1_500); expect(got.at(-1)).toBeNull();
    mark = 300; await px(`mint:${MINT}@3`, 310); expect(got.at(-1)).toBe(310); await px(`mint:${MINT}@3`, 101); expect(got.at(-1)).toBeNull(); // 101 was near the first mark, not this one
    off(); const n = got.length; await px(`mint:${MINT}@3`, 305); expect(got).toHaveLength(n);
  });
});
