// @vitest-environment jsdom
/** Second review of #4139: each test states what the change claims (or what held before it); a red test was a finding (11 of 12 were red on baf3814fb). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, isLive, setConnected, setPageDex, setTransport } from "@/lib/feed/store";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { LEAN_POLL_OPTS } from "@/lib/engine/poll";
import { usePolled, type PollOpts } from "@/hooks/lean/usePolled";
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { surfaceOf } from "@/lib/feed/surfaces"; // the page's own setting (the review had it written out)
import { LiveClient } from "@/lib/live/client";

const h = vi.hoisted(() => ({ read: null as any }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<any>()), readMarketItems: (...a: unknown[]) => h.read(...a) }));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { listPartial } from "@/lib/engine/addons/views/read";

const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const beat = (dex?: string) => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up", ...(dex ? { dex } : {}) });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const run = async (ms: number, step: number, each: () => void) => { for (let t = 0; t < ms; t += step) await act(async () => { each(); await vi.advanceTimersByTimeAsync(step); }); };
const slow = <T,>(ms: number, v: () => T) => new Promise<T>((r) => { const x = v(); setTimeout(() => r(x), ms); }); // the answer is as of the moment it was asked
const me = Keypair.generate().publicKey;
const acct = (equity: bigint, held = true) => ({ address: me, owner: me, equity, capital: equity, lockedMargin: 0n, totalInitialMargin: held ? 1n : 0n, positions: [] });
const TICKET = { list: true, account: true };
const data = (find: () => Promise<unknown>, surface = TICKET) => {
  const adapter = { getMarkets: async () => [], findAccount: find, quoteTokenAccount: async () => me } as never;
  const conn = { getTokenAccountBalance: async () => ({ value: { amount: "1" } }) } as never;
  return renderHook(() => useLeanData(adapter, conn, me, undefined, surface), { wrapper: wrap });
};

beforeEach(() => {
  vi.useFakeTimers(); _resetStore(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true });
  process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test";
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "", trades: [] }) })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); _resetFeeds(); _resetStore(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

describe("B1 a ticket number keeps its interval, whatever the feed does", () => {
  const equityAfter = async (each: () => void, step: number, latency: number) => {
    let eq = 1000n; const r = data(() => slow(latency, () => acct(eq)));
    await wait(latency + 1_000); act(() => { setConnected(true); beat(); }); await wait(8_000);
    expect(r.result.current.account?.equity).toBe(1000n);
    eq = 10n; await run(60_000, step, each);
    return r.result.current.account?.equity;
  };
  it("control: no events, 1.5 s RPC: the new equity is on screen", async () => { expect(await equityAfter(() => {}, 1_000, 1_500)).toBe(10n); });
  it("own fills every second with a 1.5 s RPC do not keep the old equity on the ticket for a minute", async () => {
    expect(await equityAfter(() => { beat(); applyFeedEvent({ kind: "trade", row: { trader: me.toBase58() } }); }, 1_000, 1_500)).toBe(10n);
  });
  it("resets every second (a socket that opens and drops) do not either", async () => {
    expect(await equityAfter(() => { beat(); applyFeedEvent({ kind: "reset" }); }, 1_000, 1_500)).toBe(10n);
  });
  it("the market list an order is sized from is still read (3 s list read, a reset every 2 s, 2 min)", async () => {
    let mark = 100n; h.read = () => slow(3_000, () => [{ address: me, label: "M", markPrice: mark, position: null, listed: true, funding: { kind: "none" } }]);
    const ctx = { conn: {}, dep: {} } as never;
    const r = renderHook(() => useMarketLimits(ctx, me), { wrapper: wrap });
    await wait(4_000); expect(r.result.current.items?.[0]?.markPrice).toBe(100n);
    act(() => { setConnected(true); beat(); }); await wait(8_000); mark = 50n;
    await run(118_000, 2_000, () => { beat(); applyFeedEvent({ kind: "reset" }); });
    expect({ mark: r.result.current.items?.[0]?.markPrice, strip: r.result.current.overdue!(Date.now()) }).toEqual({ mark: 50n, strip: null });
  });
  it("a live socket that is cut after its first frame makes such a reset storm by itself", async () => {
    const socks: any[] = []; class WS { onopen: any; onmessage: any; onclose: any; onerror: any; constructor() { socks.push(this); } send() {} close() {} }
    const c = new LiveClient({ url: () => "ws://x", WS: WS as never, hidden: () => false, random: () => 0.5 });
    let resets = 0; const off = c.feed({ ev: (e) => { if (e.kind === "reset") resets++; } });
    for (let t = 0; t < 60_000; t += 100) { const s = socks[socks.length - 1]; if (s && !s.used) { s.used = true; s.onopen(); s.onmessage({ data: JSON.stringify({ t: "bt", asOf: 1, slot: 1, passAgeMs: 1, ws: "up" }) }); setTimeout(() => s.onclose(), 300); } await vi.advanceTimersByTimeAsync(100); }
    off(); expect(resets).toBeLessThan(20);
  });
});

describe("B2 every number has an age", () => {
  const use = (read: (k: string) => Promise<unknown>, poll: PollOpts, k = "A") => renderHook(({ k, p }: { k: string; p: PollOpts }) => usePolled<unknown>(k, k, () => read(k), LEAN_POLL_OPTS, p), { wrapper: wrap, initialProps: { k, p: poll } });
  it("a read that ends while another wallet is connected still has an age when the first wallet is back", async () => {
    let ok = true; const r = use((k) => (ok ? slow(1_000, () => ({ k })) : Promise.reject(new Error("rpc"))), { oldMs: 10_000 });
    await wait(200); r.rerender({ k: "B", p: { oldMs: 10_000 } }); await wait(3_000); // A's answer comes in while B is on screen
    await wait(1_800_000); ok = false; r.rerender({ k: "A", p: { oldMs: 10_000 } }); await wait(60_000);
    // 30 min old: either held back or the strip says so
    expect(r.result.current.data === undefined || (r.result.current.overdue(Date.now()) ?? 0) > 1_000_000).toBe(true);
  });
  it("without a feed a display list whose reads fail for 5 min says so (it was read every 10 s before)", async () => {
    let ok = true; const r = use((k) => (ok ? Promise.resolve({ k }) : Promise.reject(new Error("rpc"))), { oldMs: 10_000, ticket: false, maySlow: true });
    await wait(1_000); ok = false; await wait(300_000); expect(isLive()).toBe(false);
    expect(r.result.current.overdue(Date.now())).not.toBeNull();
  });
});

describe("B3 the not-live path", () => {
  it("opening the ticket from another page with no feed at all does not blank a list the old code showed (RPC 3 s, reads every 10 s)", async () => {
    const blanks: number[] = [];
    for (const at of [0, 1_000, 2_000, 3_000, 4_000, 5_000, 6_000, 7_000, 8_000, 9_000]) {
      const r = renderHook(({ p }: { p: PollOpts }) => usePolled<unknown>("k", "k", () => slow(3_000, () => ({ n: 1 })), LEAN_POLL_OPTS, p), { wrapper: wrap, initialProps: { p: { oldMs: 10_000, ticket: false, maySlow: true } } });
      await wait(43_000 + at); r.rerender({ p: { oldMs: 10_000, ticket: true, maySlow: true } }); if (r.result.current.data === undefined) blanks.push(at); r.unmount();
    }
    expect(blanks).toEqual([]);
  });
  it("reads failed, then the ticket opens as the RPC is back: the held list returns within 20 s, not after the 65 s failure gap", async () => {
    let ok = true; const r = renderHook(({ p }: { p: PollOpts }) => usePolled<unknown>("k", "k", () => (ok ? Promise.resolve({ n: 1 }) : Promise.reject(new Error("429"))), LEAN_POLL_OPTS, p), { wrapper: wrap, initialProps: { p: { oldMs: 10_000, ticket: false, maySlow: true } } });
    await wait(9_000); ok = false; await wait(200_000); r.rerender({ p: { oldMs: 10_000, ticket: true, maySlow: true } });
    ok = true; await wait(20_000); expect(r.result.current.data).toEqual({ n: 1 });
  });
});

describe("B4 a stretched read must be worth keeping", () => {
  it("a list read that came back incomplete is tried again at the old 30 s, not after 5 min of a live feed", async () => {
    let calls = 0; const real = await vi.importActual<any>("@/lib/engine/addons/views/read");
    h.read = async () => { calls++; return real.readMarketItems({ conn: { getSlot: async () => { throw new Error("429"); } }, lean: { getMarkets: async () => { throw new Error("429"); } }, dep: {} }, null); };
    const ctx = { conn: {}, dep: {} } as never;
    const r = renderHook(() => { useIndexerTrades({ trader: null }); return useMarketLimits(ctx, null, undefined, { ticket: false, maySlow: true }); }, { wrapper: wrap });
    await wait(500); act(() => { setConnected(true); }); await run(45_000, 5_000, () => beat());
    expect({ err: r.result.current.error, partial: r.result.current.items && listPartial(r.result.current.items) }).toEqual({ err: null, partial: true });
    const n = calls; await run(120_000, 5_000, () => beat()); expect(calls - n).toBeGreaterThanOrEqual(3);
  });
  it("money put in from another device shows on /dashboard within the old 10 s to a minute", async () => {
    let eq = 0n; const r = data(async () => acct(eq, false), surfaceOf("/dashboard")); await wait(500); act(() => { setConnected(true); }); await run(40_000, 5_000, () => beat());
    eq = 500n; await run(60_000, 5_000, () => beat());
    expect({ eq: r.result.current.account?.equity, strip: r.result.current.overdue!(Date.now()) }).toEqual({ eq: 500n, strip: null });
  });
});

describe("B5 a live server that relays another deployment's indexer", () => {
  it("its trade rows do not enter this page's history", async () => {
    act(() => { setTransport("hub"); setPageDex("DEX_A"); setConnected(true); beat("DEX_B"); });
    const r = renderHook(() => useIndexerTrades({ trader: "T1", limit: 10 }), { wrapper: wrap }); await wait(500);
    act(() => { setTransport("hub"); setConnected(true); beat("DEX_B"); }); expect(isLive()).toBe(false); expect(r.result.current.rows).toEqual([]);
    await act(async () => { applyFeedEvent({ kind: "trade", row: { tx_signature: "x", leg_index: 0, slab_address: "M", trader: "T1", side: "long", size: "1000000", price: 5, fee: 0, is_liquidation: false, created_at: "2026-12-25T00:00:00Z" } }); await vi.advanceTimersByTimeAsync(100); });
    expect(r.result.current.rows).toEqual([]);
  });
});
