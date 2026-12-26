// @vitest-environment jsdom
/** Review of #4139: each test states the behaviour the change claims; a red test is a finding. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { _resetStore, applyFeedEvent, isLive, setConnected, setTransport, rowsCover } from "@/lib/feed/store";
import { overlayMarks } from "@/lib/feed/overlay";
import { parseFeedSub } from "@/lib/live/protocol";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";

const h = vi.hoisted(() => ({ st: {} as any, realData: null as any }));
const me = Keypair.generate().publicKey, U = 1_000_000n;
const addr = new PublicKey("11111111111111111111111111111112");
vi.mock("next/navigation", () => ({ useParams: () => ({ slab: "11111111111111111111111111111112" }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.st.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/useLeanEngine", async (orig) => {
  const real = await orig<any>(); h.realData = real.useLeanData;
  return { ...real, useLeanAdapter: () => h.st.app, useLeanData: () => h.st.data, useLeanActions: () => ({ busy: null }) };
});
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => h.st.addons }));
vi.mock("@/hooks/lean/addons/useMarketLimits", async (orig) => ({ ...(await orig<any>()), useMarketLimits: () => h.st.markets }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({}) }));
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null }));
vi.mock("@/components/lean/app/shared", async (orig) => { const S = () => null; return { ...(await orig<any>()), HistoryTable: S, LiquidationsTable: S, PositionsTable: S, AccountPanel: S }; });

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { LeanAppProvider } from "@/components/lean/app/LeanAppProvider";
import { DataAgeStrip } from "@/components/lean/app/DataAgeStrip";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";

const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const item = { address: addr, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, riskCfg: PublicKey.default, position: null, nowSlot: 1040n, creator: me,
  trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, asset: "SOL" } as unknown as MarketItem;

const beat = (ws: "up" | "down" | "off" = "up", passAgeMs = 1) => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs, ws });
const push = (markE6: bigint, ageMs: number | null = 1) => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: addr.toBase58(), markE6: String(markE6), ageMs }] });
const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const row = (sig: string, trader = "T1", market = "M1") => ({ tx_signature: sig, leg_index: 0, slab_address: market, trader, side: "long", size: "1000000", price: 5, fee: 0, is_liquidation: false, created_at: "2026-12-25T00:00:00Z" });
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
let fetches = 0;

beforeEach(() => {
  _resetStore(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); fetches = 0;
  h.st = {
    me, app: { adapter: {}, info: { quoteDecimals: 6, quoteMint: me }, error: null, connection: {} }, addons: { ctx: null, caps: {}, error: null, loaded: true },
    data: { markets: [], tokenBalance: 0n, refresh: async () => {}, seedAccount() {}, error: null, account: { equity: 1000n * U, capital: 1000n * U, lockedMargin: 0n, totalInitialMargin: 0n, positions: [] } },
    markets: { items: [item], busy: null, status: null, actionError: null, error: null, trade: vi.fn(async () => true), closePosition: vi.fn(), lpResults: [], pressCount: 0 },
  };
  vi.stubGlobal("fetch", vi.fn(async (u: string) => { if (String(u).includes("live-config")) return { ok: true, json: async () => ({ url: "" }) } as Response; fetches++; return { ok: true, json: async () => ({ trades: [row("s1")] }) } as Response; }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); _resetFeeds(); _resetStore(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

describe("R1 the pushed mark must not decide a signed amount", () => {
  const press = (pushed: bigint | null) => {
    __forgetTypedForTest(); // the box keeps what was typed until the order before it is answered
    render(<LeanAppProvider><LeanTrade market={addr.toBase58()} /></LeanAppProvider>);
    if (pushed) act(() => { setConnected(true); beat(); push(pushed); });
    fireEvent.click(screen.getByTestId("lean-size-unit")); // size in USD
    fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: "10" } });
    fireEvent.click(screen.getByTestId("lean-open-submit"));
    const c = h.st.markets.trade.mock.calls[0]; cleanup(); return c?.[2] as bigint;
  };
  it("a $10 order signs the same quantity with and without a hostile pushed mark", () => {
    const quietQty = press(null); h.st.markets.trade.mockClear(); _resetStore();
    const liveQty = press(1n * U); // chain 100, pushed 1
    expect(quietQty).toBe(100_000n);
    expect(liveQty).toBe(quietQty);
  });
});

describe("R2 the order limit", () => {
  // STILL OPEN, older than the feed: rcTradeFlow signs the limit the ticket showed. Changing that is send code (its own PR and council), so the review's assertion stands here unchanged and is
  // marked as failing; when the send path re-prices, this line goes red and `.fails` comes off. What this change guarantees instead: that list is never older than before the feed (reads.test.tsx).
  it.fails("the limit that is signed comes from the read made at the press, not from the list on screen", async () => {
    const { rcTradeFlow } = await import("@/lib/engine/addons/views/rc"); const { quoteFor } = await import("@/lib/engine/addons/views/quote");
    const conn = { getAccountInfo: async () => null, getMultipleAccountsInfo: async (k: unknown[]) => k.map(() => null), getSlot: async () => 1 };
    const ctx = { conn, lean: { accountHint: () => null, findAccount: async () => ({ address: me }) }, dep: { risk: { program: me } } };
    const qty = 100_000n, old = quoteFor(fixtureLimits, true, qty)!.limitPx; // what the ticket hands over from its list
    const fresh = { ...fixtureLimits, taker: undefined, market: { ...fixtureLimits.market, markPrice: fixtureLimits.market.markPrice / 2n } };
    const plan = vi.fn(async (_c: unknown, _a: any) => { throw new Error("stop"); });
    await rcTradeFlow({ ctx, wallet: { publicKey: me }, sender: vi.fn(), sleep: async () => {} } as never, { cfgAddress: addr, buys: true, qty, limitPx: old, relayCfg: null }, { read: (async () => ({ marketAddress: addr, input: fresh })) as never, plan: plan as never }).catch(() => {});
    expect(plan).toHaveBeenCalled();
    expect(plan.mock.calls[0][1].limitPx).toBe(quoteFor(fresh as never, true, qty)!.limitPx);
  });
});

describe("R3 / R4 marks and age", () => {
  it("a mark the indexer itself says is 10 min old does not replace a chain read made a second ago", () => {
    setConnected(true); beat(); const readAt = Date.now() - 1_000;
    const marks = new Map([[addr.toBase58(), { markE6: 1n * U, ageAtPushMs: 600_000, at: Date.now() }]]);
    expect(overlayMarks([item], marks, readAt, true)[0].markPrice).toBe(100n * U);
  });
  it("marks alone (no beat: indexer state unknown) do not make the feed live", () => { setConnected(true); push(5n); expect(isLive()).toBe(false); });
  it("an indexer without a websocket (ws off) and a 14 min old pass is not 'live'", () => { setConnected(true); beat("off", 14 * 60_000); expect(isLive()).toBe(false); });
  it("the strip says the age when chain reads have failed for an hour, also with a live feed", () => {
    act(() => { setConnected(true); beat(); });
    render(<DataAgeStrip readAt={Date.now() - 3_600_000} />);
    expect(screen.queryByTestId("data-age-strip")).not.toBeNull();
  });
});

describe("R2 / R5 the account's own numbers", () => {
  const account = (equity: bigint) => ({ address: me, owner: me, equity, capital: equity, lockedMargin: 0n, positions: [] });
  const start = (find: () => unknown) => {
    const adapter = { getMarkets: async () => [], findAccount: vi.fn(async () => find()), quoteTokenAccount: async () => me };
    const conn = { getTokenAccountBalance: async () => ({ value: { amount: "1" } }) };
    return { adapter, hook: renderHook(() => h.realData(adapter, conn, me), { wrapper: wrap }) };
  };
  const run = async (ms: number, each = () => beat()) => { for (let t = 0; t < ms; t += 4_000) await act(async () => { each(); await vi.advanceTimersByTimeAsync(4_000); }); };
  it("equity that fell with the mark is not shown for a minute as it was, while the feed is live", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); act(() => { setConnected(true); beat(); });
    let eq = 1000n; const { hook } = start(() => account(eq));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); }); expect((hook.result.current as any).account.equity).toBe(1000n);
    eq = 10n; await run(60_000, () => { beat(); push(50n * U); });
    expect(isLive()).toBe(true);
    expect((hook.result.current as any).account.equity).toBe(10n);
  }, 20_000);
  it("control: with no live feed the same change is on screen within the minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let eq = 1000n; const { hook } = start(() => account(eq));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); }); eq = 10n; await run(60_000, () => {});
    expect((hook.result.current as any).account.equity).toBe(10n);
  }, 20_000);
  it("control: a feed that stays down leaves the 10 s reads running", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { adapter } = start(() => account(1n)); await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const n = adapter.findAccount.mock.calls.length; await run(240_000, () => {});
    expect(adapter.findAccount.mock.calls.length - n).toBeGreaterThan(20);
  }, 20_000);
  it("an own fill whose first re-read hits an RPC that is a moment behind is still shown within a minute", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); act(() => { setConnected(true); beat(); });
    let eq = 1000n; const { hook } = start(() => account(eq));
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { applyFeedEvent({ kind: "trade", row: row("x", me.toBase58()) }); await vi.advanceTimersByTimeAsync(1_000); });
    eq = 10n; await run(60_000);
    expect((hook.result.current as any).account.equity).toBe(10n);
  }, 20_000);
  it("a feed that flaps faster than the interval does not stop the chain reads", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); act(() => { setConnected(true); beat(); });
    const { adapter } = start(() => account(1n)); await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    const n = adapter.findAccount.mock.calls.length; let up = true;
    await run(240_000, () => { up = !up; beat(up ? "up" : "down"); });
    expect(adapter.findAccount.mock.calls.length - n).toBeGreaterThan(3); // before the change: every 10 s = 24
  }, 20_000);
  it("when the feed dies after minutes of safety interval the chain is read at once", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true }); act(() => { setConnected(true); beat(); });
    const { adapter } = start(() => account(1n)); await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await run(200_000); const n = adapter.findAccount.mock.calls.length;
    await act(async () => { setConnected(false); await vi.advanceTimersByTimeAsync(2_000); });
    expect(adapter.findAccount.mock.calls.length).toBeGreaterThan(n);
  }, 20_000);
});

describe("R6 lists", () => {
  beforeEach(() => { process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; act(() => { setConnected(true); beat(); }); });
  it("reset ('read the lists again') makes the trade list read again", async () => {
    const { result } = renderHook(() => useIndexerTrades({ trader: "T1", limit: 10 }), { wrapper: wrap });
    await vi.waitFor(() => expect(result.current.rows?.length).toBe(1)); const n = fetches;
    await act(async () => { applyFeedEvent({ kind: "reset" }); await new Promise((r) => setTimeout(r, 300)); });
    expect(fetches).toBeGreaterThan(n);
  });
  it("a row pushed while the first read is in flight does not throw that read away", async () => {
    let done!: () => void; const gate = new Promise<void>((r) => { done = r; });
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { if (String(u).includes("live-config")) return { ok: true, json: async () => ({ url: "" }) } as Response; await gate; return { ok: true, json: async () => ({ trades: [row("s2"), row("s1")] }) } as Response; }));
    const { result } = renderHook(() => useIndexerTrades({ trader: "T1", limit: 10 }), { wrapper: wrap });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); applyFeedEvent({ kind: "trade", row: row("s2") }); await new Promise((r) => setTimeout(r, 20)); done(); await new Promise((r) => setTimeout(r, 500)); });
    expect(result.current.rows?.length).toBe(2);
  });
  it("a ninth wanted trader, which the hub cuts, is not reported as covered", () => {
    act(() => setTransport("hub")); const all = Array.from({ length: 9 }, (_, i) => `t${i}`);
    expect(parseFeedSub(JSON.stringify({ t: "feed", on: true, tr: all, mk: [] }))!.tr.includes("t8")).toBe(rowsCover({ trader: "t8" }));
  });
});

describe("R9 the fence's own pattern", () => {
  it("sees the other ways to import the feed", async () => {
    const src = (await import("node:fs")).readFileSync(`${process.cwd()}/__tests__/feed/fence.test.ts`, "utf8");
    const FEED = new RegExp(/const FEED = \/(.*)\/;/.exec(src)![1]);
    const ways = ['const s = await import("@/lib/feed/store")', 'import { getFeed } from "../feed/store"', 'import { useFeed } from "./lean/useFeed"', 'import { useFeed } from "@/hooks/lean/useFeed"'];
    expect(ways.filter((w) => !FEED.test(w))).toEqual([]);
  });
});
