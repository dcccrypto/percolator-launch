// @vitest-environment jsdom
/** When a read is due, and what a page shows while its numbers wait for one. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair } from "@solana/web3.js";
import { FAILED_GAP_MS, READ_MAX_MS, ReadBook, isDue, type ReadStamp } from "@/lib/feed/reads";
import { SAFETY_READ_MS } from "@/lib/feed/limits";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { LEAN_POLL_OPTS } from "@/lib/engine/poll";
import { usePolled, type PollOpts } from "@/hooks/lean/usePolled";
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
const beat = (ws: "up" | "down" = "up") => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws });
const run = async (ms: number, each: () => void = beat) => { for (let t = 0; t < ms; t += 5_000) await act(async () => { each(); await vi.advanceTimersByTimeAsync(5_000); }); };
beforeEach(() => { vi.useFakeTimers(); _resetStore(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "", trades: [] }) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); _resetFeeds(); _resetStore(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

describe("isDue", () => {
  const s = (o: Partial<ReadStamp> = {}): ReadStamp => ({ startedAt: 100_000, inflight: false, failed: false, okAt: 100_000, okDoneAt: 100_100, ...o });
  const none = { quietSince: null, droppedAt: 0 }, due = (x: ReadStamp, age: number, f = none as { quietSince: number | null; droppedAt: number }) => isDue(x, x.startedAt + age, 10_000, SAFETY_READ_MS, f);
  it("the old interval without the feed, the safety interval with it, but only for a read that began after the feed covered it", () => {
    expect([due(s(), 9_000), due(s(), 10_000)]).toEqual([false, true]);
    expect([due(s(), 299_000, { quietSince: 100_000, droppedAt: 0 }), due(s(), 300_000, { quietSince: 100_000, droppedAt: 0 })]).toEqual([false, true]);
    expect(due(s(), 10_000, { quietSince: 100_001, droppedAt: 0 })).toBe(true);
  });
  it("a feed that dropped after the read began makes it due at once", () => { expect(due(s(), 2_000, { quietSince: null, droppedAt: 101_500 })).toBe(true); expect(due(s(), 2_000, { quietSince: null, droppedAt: 99_000 })).toBe(false); });
  it("never while one is in flight (run() ends one that hangs); after a failure 10, 20, 40, 60 s after it ended; never before the first; at once if the clock went back", () => {
    for (const age of [-5, 30_000, READ_MAX_MS, 9e9]) expect(due(s({ inflight: true }), age)).toBe(false);
    for (const [fails, gap] of [[1, 10_000], [2, 20_000], [3, 40_000], [4, FAILED_GAP_MS], [50, FAILED_GAP_MS]]) expect([due(s({ failed: true, fails, endedAt: 105_000 }), 5_000 + gap - 1), due(s({ failed: true, fails, endedAt: 105_000 }), 5_000 + gap)]).toEqual([false, true]);
    expect(isDue(s({ startedAt: 0 }), 9e9, 10_000, SAFETY_READ_MS, none)).toBe(false); expect(due(s(), -5)).toBe(true);
  });
  it("a finished read whose answer was thrown away is made again at once, whatever the feed covers", () => {
    const f = { quietSince: 50_000, droppedAt: 0 }; expect([due(s({ okAt: null }), 1_000, f), due(s({ okAt: 90_000 }), 1_000, f), due(s(), 1_000, f), due(s({ okAt: null, failed: true }), 1_000, f)]).toEqual([true, true, false, false]);
  });
  it("an older read that ends late does not end the newer one", async () => {
    const b = new ReadBook(); let a!: () => void, c!: () => void;
    const p = b.run("k", () => new Promise<void>((r) => { a = r; })), q = b.run("k", () => new Promise<void>((r) => { c = r; }));
    a(); await p; expect(b.get("k").inflight).toBe(true); c(); await q; expect(b.get("k").inflight).toBe(false);
  });
});

describe("usePolled", () => {
  const start = (poll: PollOpts, read = vi.fn(async () => ({ n: 1 }))) => ({ read, h: renderHook(({ p }: { p: PollOpts }) => { useIndexerTrades({ trader: null }); return usePolled<{ n: number }>("k", "k", read, LEAN_POLL_OPTS, p); }, { wrapper: wrap, initialProps: { p: poll } }) });
  beforeEach(() => { process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; });
  const live = async () => { await act(async () => { await vi.advanceTimersByTimeAsync(500); }); await run(30_000); };

  it("a ticket read keeps its interval with a live feed; a display read is stretched to the safety interval", async () => {
    for (const [ticket, lo, hi] of [[true, 29, 31], [false, 0, 1]] as const) {
      const { read, h } = start({ oldMs: 10_000, maySlow: true, ticket }); await live(); const n = read.mock.calls.length; await run(300_000);
      expect([ticket, read.mock.calls.length - n >= lo, read.mock.calls.length - n <= hi]).toEqual([ticket, true, true]); h.unmount(); _resetStore(); _resetFeeds();
    }
  });
  it("opening a ticket on a number read slowly: it is held back until a new read is in, even when the new read says the same; a young number is not", async () => {
    let gate: Promise<void> | null = null, open = () => {}; const read = vi.fn(async () => { if (gate) await gate; return { n: 1 }; });
    const { h } = start({ oldMs: 10_000, maySlow: true, ticket: false }, read); await live(); await run(60_000);
    const n = read.mock.calls.length; expect(h.result.current.data).toEqual({ n: 1 });
    gate = new Promise<void>((r) => { open = r; });
    h.rerender({ p: { oldMs: 10_000, maySlow: true, ticket: true } }); expect(h.result.current.data).toBeUndefined();
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); }); expect(read.mock.calls.length).toBe(n + 1); expect(h.result.current.data).toBeUndefined();
    await act(async () => { open(); await vi.advanceTimersByTimeAsync(10); }); expect(h.result.current.data).toEqual({ n: 1 });
    gate = null; h.rerender({ p: { oldMs: 10_000, maySlow: true, ticket: false } }); h.rerender({ p: { oldMs: 10_000, maySlow: true, ticket: true } }); expect(h.result.current.data).toEqual({ n: 1 });
  });
  it("says when its number is over its limit, though the read keeps failing, and tries again after the retries are used up", async () => {
    let ok = true; const read = vi.fn(async () => { if (!ok) throw new Error("rpc"); return { n: 1 }; });
    const { h } = start({ oldMs: 10_000 }, read); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); expect(h.result.current.overdue(Date.now())).toBeNull();
    ok = false; await run(600_000, () => {}); expect(h.result.current.overdue(Date.now())).toBeGreaterThan(500_000);
    ok = true; await run(FAILED_GAP_MS + 5_000, () => {}); expect(h.result.current.overdue(Date.now())).toBeNull();
  });
});

describe("the account on a display page", () => {
  const me = Keypair.generate().publicKey, mkt = Keypair.generate().publicKey.toBase58(), DISPLAY = { list: false, account: false };
  const acct = (held: boolean, equity = 5n) => ({ address: me, owner: me, equity, capital: 5n, lockedMargin: 0n, totalInitialMargin: held ? 1n : 0n, positions: held ? [{ marketId: "m", marketAddress: mkt }] : [] });
  const start = (find: () => unknown, surface = DISPLAY) => {
    const calls = { list: 0, account: 0, bal: 0 };
    const adapter = { getMarkets: async () => { calls.list++; return []; }, findAccount: async () => { calls.account++; return find(); }, quoteTokenAccount: async () => me } as never;
    const conn = { getTokenAccountBalance: async () => { calls.bal++; return { value: { amount: "1" } }; } } as never;
    process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test";
    return { calls, h: renderHook(() => useLeanData(adapter, conn, me, undefined, surface), { wrapper: wrap }) };
  };
  const count = async (c: { list: number; account: number; bal: number }, ms: number) => { const a = { ...c }; await run(ms); return { list: c.list - a.list, account: c.account - a.account, bal: c.bal - a.bal }; };
  it("idle wallet: at most the safety reads; the same wallet on a ticket page: the old intervals", async () => {
    const a = start(() => acct(false)); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); await run(40_000);
    expect(await count(a.calls, 240_000)).toEqual({ list: 0, account: 0, bal: 0 }); a.h.unmount(); _resetStore(); _resetFeeds();
    const b = start(() => acct(false), { list: true, account: true }); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); await run(40_000);
    const n = await count(b.calls, 240_000); expect(n.list).toBeGreaterThanOrEqual(23); expect(n.account).toBeGreaterThanOrEqual(23); expect(n.bal).toBeGreaterThanOrEqual(7);
  });
  it("a wallet with a position keeps every interval, and a pushed mark of that market reads the account again (throttled); one of another market does not", async () => {
    const { calls } = start(() => acct(true)); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); await run(40_000);
    const n = await count(calls, 240_000); expect(n.list).toBeGreaterThanOrEqual(23); expect(n.account).toBeGreaterThanOrEqual(23);
    const push = (market: string, v: number) => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market, markE6: String(v), ageMs: 1 }] });
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000); }); let c = calls.account;
    await act(async () => { push("other", 5); await vi.advanceTimersByTimeAsync(100); }); expect(calls.account).toBe(c);
    await act(async () => { push(mkt, 5); await vi.advanceTimersByTimeAsync(100); }); expect(calls.account).toBe(c + 1); c = calls.account;
    await act(async () => { for (let i = 0; i < 20; i++) push(mkt, 10 + i); await vi.advanceTimersByTimeAsync(100); }); expect(calls.account).toBe(c);
  });
  it("the wallet's own pushed trade reads the chain at once and twice more", async () => {
    const { calls } = start(() => acct(false)); await act(async () => { await vi.advanceTimersByTimeAsync(500); }); await run(40_000);
    const c = calls.account; await act(async () => { applyFeedEvent({ kind: "trade", row: { trader: me.toBase58() } }); await vi.advanceTimersByTimeAsync(100); }); expect(calls.account).toBe(c + 1);
    await act(async () => { beat(); await vi.advanceTimersByTimeAsync(6_500); }); expect(calls.account).toBe(c + 3);
  });
});
