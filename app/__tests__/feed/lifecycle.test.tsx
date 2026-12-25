// @vitest-environment jsdom
/**
 * The life of one read, from start to end, whoever asked for it: one per key at a time, it runs to its own end, a read that never ends is ended for it, and while nothing is on screen the page says so.
 * Also what the rules rest on: a number is covered by the feed only from the moment this page listened for it, and a refused read is tried again more and more slowly.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";
import { _resetWants } from "@/lib/feed/wants";
import { TICKET_LATE_MS } from "@/lib/feed/limits";
import * as reads from "@/lib/feed/reads";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { LEAN_POLL_OPTS } from "@/lib/engine/poll";
import { usePolled, type PollOpts } from "@/hooks/lean/usePolled";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { DataAgeStrip } from "@/components/lean/app/DataAgeStrip";
import { ListReadAt } from "@/components/lean/app/displayMarks";
import { getSnapshot } from "@/lib/priceStore/priceStore";

const h = vi.hoisted(() => ({ live: null as any }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/useLiveMark", () => ({ watchLive: (_k: string, on: (s: unknown) => void) => { h.live = on; return () => {}; }, sharedLiveUrl: () => ({ url: "", settled: true }), sharedLiveClient: () => null }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ account: null }) }));
import { LeanChart } from "@/components/lean/app/trade/LeanChart";

const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const beat = () => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const later = <T,>(v: T, ms: number) => new Promise<T>((ok) => setTimeout(() => ok(v), ms));
beforeEach(() => { vi.useFakeTimers(); _resetStore(); _resetWants(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "", trades: [] }) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); _resetFeeds(); _resetStore(); _resetWants(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });
const use = (read: (k: string) => Promise<unknown>, p: PollOpts, k = "A") => renderHook(({ k, p }: { k: string; p: PollOpts }) => usePolled<unknown>(k, k, () => read(k), LEAN_POLL_OPTS, p), { wrapper: wrap, initialProps: { k, p } });
const liveFor = async (ms: number) => { for (let t = 0; t < ms; t += 5_000) { act(() => beat()); await wait(5_000); } };

describe("one read at a time, to its own end", () => {
  it.each([33_000, 100_000, 200_000, 280_000])("reads of %i ms are all shown, never two at once, and events, page changes and a set-back clock do not restart one", async (ms) => {
    let on = 0, most = 0, done = 0; const r = use(async () => { on++; most = Math.max(most, on); const at = Date.now(); await later(0, ms); on--; done++; return { at }; }, { oldMs: 10_000 });
    let shown = 0, was: unknown; const t0 = Date.now();
    for (let i = 0; Date.now() - t0 < 4 * ms + 30_000 && i < 2_000; i++) {
      act(() => { r.result.current.kick(); if (i % 7 === 0) applyFeedEvent({ kind: "reset" }); if (i % 11 === 0) r.rerender({ k: "A", p: { oldMs: 10_000, ticket: i % 2 === 0 } }); });
      if (i === 9) vi.setSystemTime(Date.now() - 3_000);
      await wait(1_500); if (r.result.current.data && r.result.current.data !== was) { was = r.result.current.data; shown++; }
    }
    expect({ most, all: shown === done, some: shown >= 3 }).toEqual({ most: 1, all: true, some: true });
  });
  it("a read that never comes back is ended as an error, and the next one is made", async () => {
    let n = 0; const r = use(() => (n++ === 0 ? new Promise(() => {}) : Promise.resolve({ n })), { oldMs: 10_000 });
    await wait(reads.READ_MAX_MS - 1_000); expect(n).toBe(1); await wait(2_000); expect(r.result.current.error).toBeInstanceOf(Error);
    await wait(15_000); expect(r.result.current.data).toEqual({ n: 2 }); expect(r.result.current.error).toBeUndefined();
  });
  it("its answer changes nothing when it comes after that", async () => {
    const b = new reads.ReadBook(); let end!: (v: number) => void; const p = b.run("k", () => new Promise<number>((ok) => { end = ok; })).catch(() => "late");
    await vi.advanceTimersByTimeAsync(reads.READ_MAX_MS); expect(await p).toBe("late"); const s = { ...b.get("k") }; expect([s.inflight, s.failed]).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(5_000); end(1); await vi.advanceTimersByTimeAsync(10); expect(b.get("k")).toEqual(s);
  });
  it("nothing on screen for too long is said, whether the read is slow, hangs or fails; not once a number is there, nor for a number that is there and old", async () => {
    for (const read of [() => new Promise(() => {}), () => later({ n: 1 }, 60_000), async () => { await later(0, 5_000); throw new Error("429"); }]) {
      const r = use(read as never, { oldMs: 10_000 }), w = () => r.result.current.waiting(Date.now()); await wait(TICKET_LATE_MS - 1_000); expect(w()).toBeNull();
      await wait(2_000); expect(w()).toBeGreaterThan(TICKET_LATE_MS); r.unmount();
    }
    const r = use(() => later({ n: 1 }, 40_000), { oldMs: 10_000 }); await wait(39_000); expect(r.result.current.waiting(Date.now())).not.toBeNull(); await wait(2_000); expect(r.result.current.data).toEqual({ n: 1 }); expect(r.result.current.waiting(Date.now())).toBeNull();
  });
  it("a number held back for a ticket counts as nothing on screen", async () => {
    let hang = false; const r = use(() => (hang ? new Promise(() => {}) : Promise.resolve({ n: 1 })), { oldMs: 10_000, ticket: false }); await wait(500); hang = true; await wait(60_000);
    r.rerender({ k: "A", p: { oldMs: 10_000, ticket: true } }); expect(r.result.current.data).toBeUndefined(); expect(r.result.current.waiting(Date.now())).toBeNull(); await wait(TICKET_LATE_MS + 1_000); expect(r.result.current.waiting(Date.now())).not.toBeNull();
  });
  it("the strip says it, and looks again at once when the tab is shown", async () => {
    let w: number | null = null, old: number | null = null; render(<DataAgeStrip overdue={() => old} waiting={() => w} />); expect(screen.queryByTestId("data-age-strip")).toBeNull();
    w = 31_000; await wait(5_000); expect(screen.getByTestId("data-age-strip").textContent).toMatch(/long to load/); w = null; old = 3_600_000; await wait(100);
    act(() => { document.dispatchEvent(new Event("visibilitychange")); }); expect(screen.getByTestId("data-age-strip").textContent).toMatch(/60 min ago/);
  });
});

describe("a refused read is tried again more and more slowly, whoever asks", () => {
  it("10, 20, 40, then 60 s after each failure, also with an event of the feed every second; one success starts over", async () => {
    let ok = false; const at: number[] = []; const r = use(async () => { at.push(Date.now()); if (!ok) throw new Error("429"); return { n: at.length }; }, { oldMs: 10_000 });
    for (let i = 0; i < 400; i++) { act(() => r.result.current.kick()); await wait(1_000); }
    const gaps = at.slice(1).map((t, i) => Math.round((t - at[i]) / 1_000)); gaps.forEach((g, i) => { const want = Math.min(60, 10 * 2 ** i); expect(g).toBeGreaterThanOrEqual(want); expect(g).toBeLessThanOrEqual(want + 2); });
    ok = true; await wait(62_000); expect(r.result.current.data).toBeDefined(); ok = false; await wait(11_000); const n = at.length; await wait(12_000); expect(at.length).toBe(n + 1);
  });
});

describe("covered only from the moment this page listened", () => {
  it("any read: a wallet that was off screen is not stretched on what the feed said meanwhile", async () => {
    const n = { A: 0, B: 0 } as Record<string, number>; const r = renderHook(({ k }: { k: string }) => { useIndexerTrades({ trader: null }); return usePolled<unknown>(k, k, async (): Promise<unknown> => { n[k]++; return { n: n[k] }; }, LEAN_POLL_OPTS, { oldMs: 10_000, maySlow: true, ticket: false }); }, { wrapper: wrap, initialProps: { k: "A" } });
    await liveFor(30_000); act(() => r.result.current.kick()); await wait(100); const a = n.A; r.rerender({ k: "B" }); await wait(1_000); r.rerender({ k: "A" }); await liveFor(15_000); expect(n.A).toBeGreaterThan(a); // SWR does not read on return so soon after a read; before: up to 300 s
    const b = n.A; await liveFor(60_000); expect(n.A).toBe(b); // and covered again after that one read
  });
  const row = (i: number) => ({ slab_address: "M", leg_index: 0, tx_signature: `s${i}`, trader: "T", side: "long", size: "1000000", price: 1, created_at: "2026-12-25T00:00:00Z", slot: i });
  it.each([[3_000, 15_500], [16_000, 300], [60_000, 300]])("history left for %i ms: a fill of that time is there %i ms after coming back", async (away, within) => {
    let rows = [row(1)]; vi.stubGlobal("fetch", vi.fn(async (u: string) => ({ ok: true, json: async () => (String(u).includes("/lean/trades") ? { trades: rows } : { url: "" }) })));
    const r = renderHook(({ on }: { on: boolean }) => useIndexerTrades({ trader: on ? "T" : null }), { wrapper: wrap, initialProps: { on: false } });
    act(() => { setConnected(true); }); await liveFor(15_000); r.rerender({ on: true }); await wait(500); expect(r.result.current.rows).toHaveLength(1);
    r.rerender({ on: false }); rows = [row(2), row(1)]; await wait(1_000); act(() => applyFeedEvent({ kind: "trade", row: row(2) })); if (away > 5_000) await liveFor(away - 1_000); else await wait(away - 1_000);
    r.rerender({ on: true }); await wait(within); expect(r.result.current.rows).toHaveLength(2);
  });
  it("a pushed fill is on screen at once, also while a read of the list hangs, and that read still counts", async () => {
    let open: ((v: unknown) => void) | null = null, hang = false; const answer = (rows: unknown[]) => ({ ok: true, json: async () => ({ trades: rows }) });
    vi.stubGlobal("fetch", vi.fn((u: string) => (String(u).includes("/lean/trades") ? (hang ? new Promise((ok) => { open = ok; }) : Promise.resolve(answer([row(1)]))) : Promise.resolve({ ok: true, json: async () => ({ url: "" }) }))));
    const r = renderHook(() => useIndexerTrades({ trader: "T" }), { wrapper: wrap }); await wait(500); hang = true; await wait(16_000); expect(open).not.toBeNull();
    act(() => applyFeedEvent({ kind: "trade", row: row(2) })); await wait(10); const ids = () => r.result.current.rows!.map((x) => x.tx_signature); expect(ids()).toEqual(["s2", "s1"]);
    await wait(60_000); act(() => applyFeedEvent({ kind: "trade", row: row(3) })); await wait(10); expect(ids()).toEqual(["s3", "s2", "s1"]);
    hang = false; await act(async () => { open!(answer([row(2), row(1)])); await vi.advanceTimersByTimeAsync(50); }); expect(ids()).toEqual(["s3", "s2", "s1"]);
  });
});

describe("the chart when the live stream stops", () => {
  const item = (address: unknown, mark: bigint) => ({ address, asset: "MEME", mint: Keypair.generate().publicKey.toBase58(), unitExp: 0, markPrice: mark }) as never;
  const px = (a: { toBase58(): string }) => getSnapshot(a.toBase58()).priceUsd;
  it("a mark that is itself too old (a laptop that slept) is not drawn as current; the next chain read is, also when it says the same", async () => {
    const a = Keypair.generate().publicKey, it0 = item(a, 100_000_000n); let readAt = Date.now();
    render(<ListReadAt.Provider value={() => readAt}><LeanChart it={it0} /></ListReadAt.Provider>); act(() => h.live({ status: "live", price: 119 })); await wait(50); expect(px(a)).toBe(119);
    vi.setSystemTime(Date.now() + 3_600_000); act(() => h.live({ status: "stale", price: 119 })); await wait(5_000); expect(px(a)).toBe(119);
    readAt = Date.now(); await wait(1_500); expect(px(a)).toBe(100);
  });
  it("and if the stream is back first, its price stays", async () => {
    const a = Keypair.generate().publicKey, it0 = item(a, 100_000_000n); let readAt = Date.now();
    render(<ListReadAt.Provider value={() => readAt}><LeanChart it={it0} /></ListReadAt.Provider>); act(() => h.live({ status: "live", price: 119 })); await wait(50); vi.setSystemTime(Date.now() + 3_600_000); act(() => h.live({ status: "stale", price: 119 }));
    act(() => h.live({ status: "live", price: 121 })); await wait(15_000); readAt = Date.now(); await wait(5_000); expect(px(a)).toBe(121); // also when the live price has not moved for a while
  });
});
