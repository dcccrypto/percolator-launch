// @vitest-environment happy-dom
/**
 * One price on the real trade page: the header, the tab's title and the ticket's "Price now" are the price servers' price at every moment, whatever the token's busiest pool does beside them.
 * (Until 27 Dec the header drew the pool: on RAY it said $1.3396 while the ticket beside it said $1.3411.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { page } from "../engine/helpers/trade-page";

const h = vi.hoisted(() => ({ desk: null as unknown }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../engine/helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../engine/helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", async () => (await import("../engine/helpers/trade-page")).navigation());
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
/** dollars for one token: the market's unit is 1,000 of them */
const TOKEN = Number(P) / 1e6 / 1_000;
class WS { static all: WS[] = []; onclose?: () => void; onerror?: () => void; readyState = 1; onopen?: () => void; onmessage?: (e: { data: string }) => void; constructor(public url: string) { WS.all.push(this); } send() {} close() {} }
class IO { constructor(private f: (e: unknown[]) => void) {} observe(target: Element) { this.f([{ isIntersecting: true, target }]); } unobserve() {} disconnect() {} }
let sent: unknown[] = [], pool: number | null = null, asked = 0, runs = 0, said = P;
const desk = () => ({ view: { address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } }, readError: null,
  lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null, dropFar: () => {},
  trade: async (w: unknown) => { sent.push(w); return true; }, close: async () => true, enter: async () => true, leave: async () => true, askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true });
const market = () => ({ address: at, label: "BONK", asset: "1000BONK", displaySymbol: "1000BONK", mint: MINT, unitExp: -9, markPrice: P, bySeat: true, seat: desk().view, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  riskCfg: Keypair.generate().publicKey, relayCfg: null, position: null, status: 0, funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n } }) as unknown as MarketItem;

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
/** the page with three price servers that all say `P` again and again */
async function open() {
  const urls = [0, 1, 2].map((i) => `wss://head${++runs}-${i}.test`), it0 = market();
  h.desk = desk(); page.wallet = me; page.data = { items: [it0] };
  render(<LiveServers.Provider value={urls}><LeanTrade market={at.toBase58()} /></LiveServers.Provider>);
  const say = () => act(async () => { WS.all.forEach((s) => s.onmessage?.({ data: JSON.stringify({ t: "ready", pool: it0.riskCfg!.toBase58(), slot: "1000", price: `${said}`, capUsd: "10000000000", minUsd: "5000000", ageMs: 10 }) })); });
  await tick(700); await act(async () => { WS.all.forEach((s) => s.onopen!()); });
  const run = async (seconds: number) => { for (let i = 0; i < seconds; i++) { await say(); await tick(1_000); } };
  await run(2);
  return { run, say };
}
const mark = () => screen.getByTestId("lean-mark");

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("WebSocket", WS); vi.stubGlobal("IntersectionObserver", IO); WS.all = []; sent = []; pool = null; asked = 0; said = P; document.title = ""; __forgetTypedForTest();
  vi.stubGlobal("fetch", vi.fn(async (u: string) => {
    if (String(u).startsWith("/api/live-price")) { asked++; return new Response(JSON.stringify({ px: pool, ageMs: 100 })); }
    return new Response(JSON.stringify({ url: "" }));
  }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("one price in every place", () => {
  const dollars = (t: string | null | undefined) => Number(/\$([\d.,]+)/.exec(t ?? "")?.[1]?.replace(/,/g, ""));
  /** on the ruler and in the ticket a price has no unit, and four digits */ const plain = (e: HTMLElement) => Number.parseFloat(e.textContent!.replace(/,/g, "")), plate = () => plain(mark());
  const places = () => ({ header: plate(), title: dollars(document.title), ticket: plain(screen.getByTestId("seat-price")) });
  const same = (v: number) => { for (const [k, x] of Object.entries(places())) expect(x, k).toBeCloseTo(v, 8); };
  it("header, tab and ticket say the servers' price, together, while the pool is somewhere else", async () => {
    pool = TOKEN * 1.0025; const p = await open(); same(TOKEN);
    said = P + P / 500n; (h.desk as { lane: { prices: bigint[] } }).lane.prices = [said, said, said]; await p.say(); await tick(50); same(TOKEN * 1.002);
    expect(mark().getAttribute("data-from")).toBe("servers"); expect(mark().getAttribute("data-tick")).toBe("up");
    await tick(800); expect(mark().getAttribute("data-tick")).toBe("none");
  });
  it("no second source is asked", async () => { const p = await open(); await p.run(3); expect(asked).toBe(0); });
  // one answer in and the second not yet: the words came and went within 200 ms, and on a phone the page moved down and up with them
  it("while the servers are still answering, nothing says that the price stopped", async () => {
    const urls = [0, 1, 2].map((i) => `wss://head${++runs}-${i}.test`), it0 = market();
    h.desk = desk(); page.wallet = me; page.data = { items: [it0] };
    render(<LiveServers.Provider value={urls}><LeanTrade market={at.toBase58()} /></LiveServers.Provider>);
    const first = () => act(async () => { WS.all.filter((s) => s.url === urls[0]).forEach((s) => s.onmessage?.({ data: JSON.stringify({ t: "ready", pool: it0.riskCfg!.toBase58(), slot: "1000", price: `${P}`, capUsd: "1", minUsd: "1", ageMs: 10 }) })); });
    await tick(700); await act(async () => { WS.all.forEach((s) => s.onopen!()); }); await first();
    expect(screen.queryByTestId("lean-live-stopped")).toBeNull();
    for (let i = 0; i < 3; i++) { await tick(500); await first(); }
    expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
  });
  it("servers that stop: the page says so, and the tab no longer names a price", async () => {
    await open(); expect(document.title).toContain("$");
    await tick(12_000);
    expect(mark().getAttribute("data-live")).toBe("stopped"); expect(screen.getByTestId("lean-live-stopped")).toBeTruthy();
    expect(plate()).toBeCloseTo(TOKEN, 8);
    expect(document.title).not.toContain("$"); expect(document.title).toContain("| Percolator");
  });
});
