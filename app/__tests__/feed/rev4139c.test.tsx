// @vitest-environment jsdom
/** Third review of #4139 (head e4bc7d2bc). Tests named "Cn RED" state the claimed rule and fail on this head; "control" shows the pre-PR behaviour (plain useSWR with the old options). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import useSWR, { SWRConfig } from "swr";
import { StrictMode, type ReactNode } from "react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";
import { HOLD_SLACK_MS, TICKET_LATE_MS } from "@/lib/feed/limits";
import { DUE_TICK_MS } from "@/lib/feed/reads";
import { _resetWants } from "@/lib/feed/wants";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { LEAN_POLL_OPTS } from "@/lib/engine/poll";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import { usePolled } from "@/hooks/lean/usePolled";
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { useIndexerTrades } from "@/hooks/lean/useLeanIndexer";
import { useFeedOwnKick } from "@/hooks/lean/useFeed";

const h = vi.hoisted(() => ({ read: null as any, live: null as any, chain: [] as bigint[] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<any>()), readMarketItems: (...a: unknown[]) => h.read(...a) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ account: null }) }));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const beat = (o: { ws?: "up" | "down" } = {}) => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up", ...o });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const later = <T,>(v: () => T, ms: number) => { const x = v(); return new Promise<T>((ok) => setTimeout(() => ok(x), ms)); };
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey, M = Keypair.generate().publicKey;

beforeEach(() => { vi.useFakeTimers(); _resetStore(); _resetWants(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "" }) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); _resetFeeds(); _resetStore(); _resetWants(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

const oldHook = (read: () => Promise<unknown>, oldMs: number) => renderHook(() => { const s = useSWR("k", read, { ...LEAN_POLL_OPTS, refreshInterval: oldMs }); return { data: s.data, error: s.error }; /* SWR re-renders only for fields read while rendering */ }, { wrapper: wrap });
const newHook = (read: () => Promise<unknown>, oldMs: number) => renderHook(() => usePolled<unknown>("k", "k", read, LEAN_POLL_OPTS, { oldMs }), { wrapper: wrap });

describe("C1 no feed at all: a read that takes longer than 30 s is thrown away and started again", () => {
  const read = () => later(() => Date.now(), 33_000);
  it("control: before the PR a 33 s read is shown", async () => { const r = oldHook(read, 10_000); await wait(35_000); expect(r.result.current.data).toBeDefined(); });
  it("RED: with the PR it is never shown, in 10 minutes", async () => { const r = newHook(read, 10_000); await wait(600_000); expect(r.result.current.data).toBeDefined(); });
  it("RED: nothing is said either (no age, no error): the ticket stays on its skeleton", async () => { const r = newHook(read, 10_000); await wait(600_000); const c = r.result.current; expect(c.data !== undefined || c.error !== undefined || c.overdue(Date.now()) !== null).toBe(true); });

  /** the app's own fetch (hooks/lean/useLeanEngine.ts useLeanConnection): 8 retries, 0.4 s doubling to 8 s. One call refused 8 times still answers, after 27 to 45 s */
  const ladder = (refusals: number) => { return async () => { const at = Date.now(); let n = 0; const f = rateLimitRetryFetch({ fetchImpl: (async () => ({ status: n++ < refusals ? 429 : 200 })) as never }); await f("u"); return at; }; };
  it("control: before the PR a call that is refused 8 times and then answered is shown", async () => { vi.spyOn(Math, "random").mockReturnValue(0.5); const r = oldHook(ladder(8), 10_000); await wait(60_000); expect(r.result.current.data).toBeDefined(); });
  it("RED: with the PR the app's own 429 ladder is cut off before its last try", async () => { vi.spyOn(Math, "random").mockReturnValue(0.5); const r = newHook(ladder(8), 10_000); await wait(600_000); expect(r.result.current.data).toBeDefined(); });

  it.runIf(process.env.MEASURE_4139)("measured: reads in 10 min with no feed, 3 s and 12 s reads, 10 s interval (printed)", async () => {
    for (const d of [100, 3_000, 12_000]) { const n = [0, 0]; for (const [i, mk] of [oldHook, newHook].entries()) { const x = mk(() => { n[i]++; return later(() => n[i], d); }, 10_000); await wait(600_000); x.unmount(); cleanup(); } (await import("node:fs")).appendFileSync("/tmp/rev4139c-measure.txt", `read ${d} ms: old ${n[0]} new ${n[1]} reads\n`); }
  });

  /** a rate-limited RPC: every request is refused with probability p; a list read is `steps` requests one after the other (views/read.ts: slot / scans, feeds, batches) */
  const measure = async (which: "old" | "new", p: number, steps: number, seed: number) => {
    const r = rng(seed); let requests = 0; vi.spyOn(Math, "random").mockImplementation(r);
    const f = rateLimitRetryFetch({ fetchImpl: (async () => { requests++; await new Promise((ok) => setTimeout(ok, 150)); return { status: r() < p ? 429 : 200 }; }) as never });
    const read = async () => { const at = Date.now(); for (let i = 0; i < steps; i++) { const x = await f("u"); if (x.status !== 200) throw new Error("429"); } return at; };
    const hook = which === "old" ? oldHook(read, 30_000) : newHook(read, 30_000);
    let blank = 0, over = 0; for (let t = 0; t < 1_800; t++) { await wait(1_000); const d = hook.result.current.data as number | undefined; if (d === undefined) blank++; else if (Date.now() - d > 60_000) over++; }
    hook.unmount(); cleanup(); return { blank, over, requests };
  };
  it.runIf(process.env.MEASURE_4139)("measured: 30 min of a rate-limited RPC, old against new (printed, no assertion)", async () => {
    for (const p of [0.5, 0.7, 0.8, 0.85]) for (const steps of [3, 5]) {
      const sum = { old: { blank: 0, over: 0, requests: 0 }, new: { blank: 0, over: 0, requests: 0 } };
      for (const w of ["old", "new"] as const) for (let s = 1; s <= 4; s++) { const m = await measure(w, p, steps, 100 + s); sum[w].blank += m.blank / 4; sum[w].over += m.over / 4; sum[w].requests += m.requests / 4; }
      (await import("node:fs")).appendFileSync("/tmp/rev4139c-measure.txt", `p429=${p} steps=${steps} ${JSON.stringify(sum)}\n`);
    }
  }, 300_000);
});

describe("C2 the chart goes back to the mark of the moment the page opened when the live stream pauses", () => {
  it("RED: chain mark 100 at open, 120 now; the stream stops; the store the candle is painted from says 120", async () => {
    vi.doMock("@/hooks/useLiveMark", () => ({ watchLive: (_k: string, on: (s: unknown) => void) => { h.live = on; return () => {}; }, sharedLiveUrl: () => ({ url: "", settled: true }), sharedLiveClient: () => null }));
    vi.resetModules();
    const { LeanChart } = await import("@/components/lean/app/trade/LeanChart"); const { getSnapshot } = await import("@/lib/priceStore/priceStore");
    const it0 = { address: M, asset: "MEME", mint: B.toBase58(), unitExp: 0, markPrice: 100_000_000n } as never, it1 = { address: M, asset: "MEME", mint: B.toBase58(), unitExp: 0, markPrice: 120_000_000n } as never; // a user token: no index candles, so the chart draws from this store
    const r = render(<LeanChart it={it0} />); act(() => h.live({ status: "live", price: 119.9 })); await wait(50);
    r.rerender(<LeanChart it={it1} />); act(() => h.live({ status: "live", price: 120.1 })); await wait(50);
    act(() => h.live({ status: "stale", price: 120.1 })); await wait(60_000);
    vi.doUnmock("@/hooks/useLiveMark");
    // what TradingChart does with it (TradingChart.tsx:417-428 and :1245-1254)
    const { selectChartSource } = await import("@/lib/chart-source-select"); const { mergeMarkPriceIntoBar } = await import("@/lib/chart-live-tick");
    const src = selectChartSource({ percolator: { status: "idle", pricedBars: 0, applicable: false } as never, dex: { status: "idle", pricedBars: 0, applicable: false } as never }); expect(src).toBe("oracle");
    expect(mergeMarkPriceIntoBar(src as never, { time: 1, open: 119, high: 121, low: 119, close: 120.1 }, getSnapshot(M.toBase58()).priceUsd!).close).toBe(120);
  });
});

describe("C3 a list is called covered while nobody listened for its rows", () => {
  it("RED: history left for 3 s, own fill in between, back: the fill is there within the old 15 s", async () => {
    const me = A.toBase58(); const row = (i: number) => ({ slab_address: M.toBase58(), leg_index: 0, tx_signature: `sig${i}`, trader: me, side: "long", size: "1000000", price: 1, created_at: new Date().toISOString(), slot: i });
    let rows = [row(1)]; const f = vi.fn(async (u: string) => ({ ok: true, json: async () => (String(u).includes("/lean/trades") ? { trades: rows } : { url: "" }) })); vi.stubGlobal("fetch", f);
    const hook = renderHook(({ on }: { on: boolean }) => { useFeedOwnKick(me, () => {}); return useIndexerTrades(on ? { trader: me } : { trader: null }); }, { wrapper: wrap, initialProps: { on: false } });
    const b = setInterval(() => act(() => beat()), 5_000); act(() => { setConnected(true); beat(); }); await wait(10_000);
    hook.rerender({ on: true }); await wait(500); expect(hook.result.current.rows).toHaveLength(1);
    hook.rerender({ on: false }); await wait(1_000);
    rows = [row(2), row(1)]; act(() => applyFeedEvent({ kind: "trade", row: rows[0] })); await wait(2_000);
    hook.rerender({ on: true }); await wait(20_000); const n = hook.result.current.rows?.length;
    await wait(80_000); const n2 = hook.result.current.rows?.length; await wait(40_000); console.log("C3 rows after 20 s / 100 s / 140 s", n, n2, hook.result.current.rows?.length); clearInterval(b);
    expect(n).toBe(2);
  });
});

describe("C4 random runs, harsher than the PR's: other seeds, reads up to 28 s, more refusals, bursts, strict mode, offline and hidden phases", () => {
  async function play(seed: number, failing: boolean, strict: boolean): Promise<number> {
    const r = rng(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
    const maxRead = pick([500, 6_000, 12_000, 28_000]), idle = r() < 0.5, pBad = failing ? pick([0.2, 0.5, 0.8]) : 0;
    let me: PublicKey | null = A, ticket = r() < 0.5, down = false, visible = true;
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (visible ? "visible" : "hidden"));
    const running = new Map<string, number>(); let most = 0;
    const rpc = <T,>(key: string, v: () => T): Promise<T> => { const n = (running.get(key) ?? 0) + 1; running.set(key, n); most = Math.max(most, n); const x = v(), bad = down || r() < pBad; return new Promise<T>((ok, no) => setTimeout(() => { running.set(key, running.get(key)! - 1); if (bad) no(new Error("429")); else ok(x); }, 20 + r() * (maxRead - 20))); };
    const acct = (o: PublicKey) => ({ address: o, owner: o, equity: BigInt(Date.now()), capital: 1n, lockedMargin: 0n, totalInitialMargin: idle ? 0n : 1n, positions: idle ? [] : [{ marketId: "m", marketAddress: M.toBase58() }] });
    const adapter = { getMarkets: () => rpc(me ? "list" : "visitor list", () => [{ at: Date.now() }]), findAccount: (o: PublicKey) => rpc(`acct:${o.toBase58()}`, () => acct(o)), quoteTokenAccount: async (o: PublicKey) => o } as never;
    const conn = { getTokenAccountBalance: (o: PublicKey) => rpc(`bal:${o.toBase58()}`, () => ({ value: { amount: String(Date.now()) } })) } as never;
    h.read = (_c: unknown, o: PublicKey | null) => rpc(`limits:${o?.toBase58()}`, () => [{ address: M, label: "M", markPrice: BigInt(Date.now()), position: null, listed: true, funding: { kind: "none" } }]);
    const ctx = { conn: {}, dep: {} } as never;
    const W = ({ children }: { children: ReactNode }) => (strict ? <StrictMode>{wrap({ children })}</StrictMode> : wrap({ children }));
    const store = new Map(); const wrapper = ({ children }: { children: ReactNode }) => { const x = <SWRConfig value={{ provider: () => store }}>{children}</SWRConfig>; return strict ? <StrictMode>{x}</StrictMode> : x; }; void W;
    const hook = renderHook(({ me, ticket }: { me: PublicKey | null; ticket: boolean }) => { const s = { list: ticket, account: ticket }; const data = useLeanData(adapter, conn, me, undefined, s); return { data, m: useMarketLimits(ctx, me, undefined, { ticket, maySlow: !!data.idle }) }; }, { wrapper, initialProps: { me: A as PublicKey | null, ticket } });
    const go = () => hook.rerender({ me, ticket }); let shown = 0, shownSince = 0; const log: string[] = [];
    const ev: [string, () => void][] = [
      ["own", () => applyFeedEvent({ kind: "trade", row: { trader: (me ?? A).toBase58() } })], ["reset", () => applyFeedEvent({ kind: "reset" })],
      ["mark", () => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: M.toBase58(), markE6: String(1 + Math.floor(r() * 1e6)), ageMs: 1 }] })],
      ["burst", () => { for (let i = 0; i < 200; i++) ev[i % 3][1](); }], ["drop", () => setConnected(false)], ["open", () => { setConnected(true); beat(); }], ["ws", () => beat({ ws: "down" })],
      ["restart", () => { setConnected(false); setConnected(true); applyFeedEvent({ kind: "reset" }); beat(); }], ["wallet", () => { me = pick([A, B, null]); go(); }], ["page", () => { ticket = !ticket; go(); }],
      ["rpc", () => { down = failing && r() < 0.5; }], ["vis", () => { visible = !visible; if (visible) shownSince = Date.now(); document.dispatchEvent(new Event("visibilitychange")); }],
    ];
    const check = () => {
      if (!ticket || !me || !visible || Date.now() - shownSince < maxRead + 12_000) return; // a tab that was just shown reads again; its strip is judged separately
      const now = Date.now(), { data, m } = hook.result.current, late = [data.overdue!(now), m.overdue!(now)].some((x) => x !== null);
      const seen: [string, number, number | undefined][] = [["account", 10_000, data.account ? Number(data.account.equity) : undefined], ["base", 10_000, (data.markets?.[0] as { at?: number } | undefined)?.at], ["balance", 30_000, typeof data.tokenBalance === "bigint" ? Number(data.tokenBalance) : undefined], ["limits", 30_000, m.items?.[0] ? Number(m.items[0].markPrice) : undefined]];
      for (const [name, old, at] of seen) { if (at === undefined) continue; shown++; const age = now - at, bound = failing ? old + TICKET_LATE_MS : 2 * maxRead + old + HOLD_SLACK_MS + 2 * DUE_TICK_MS; if (age > bound && !late) throw new Error(`seed ${seed} read<=${maxRead} bad=${pBad}: ${name} ${age} ms old (max ${bound}) and no strip; ${log.slice(-12).join(", ")}`); if (age > old + TICKET_LATE_MS + 50 && !late) throw new Error(`seed ${seed}: ${name} ${age} ms old, over its limit, not reported`); }
    };
    for (let t = 0; t < 300_000;) { const step = r() < 0.6 ? 50 + r() * 500 : 1_000 + r() * 9_000; t += step; const [name, fn] = r() < 0.25 ? (["beat", () => beat()] as [string, () => void]) : r() < 0.5 ? ev[Math.floor(r() * 4)] : pick(ev); log.push(`${Math.round(t / 100) / 10}s ${name}`); act(fn); check(); await wait(step); check(); }
    failing = false; down = false; const end = pBad; if (!visible) { visible = true; document.dispatchEvent(new Event("visibilitychange")); } me = me ?? A; ticket = true; go(); await wait(150_000);
    const e = hook.result.current; if (!end && (e.data.account == null || e.data.tokenBalance == null || !e.data.markets || !e.m.items)) throw new Error(`seed ${seed}: something never came back`);
    if (most > 1 && maxRead <= 28_000) throw new Error(`seed ${seed}: ${most} reads of one key at once`);
    hook.unmount(); return shown;
  }
  const runs = async (from: number, n: number, failing: boolean, strict: boolean) => { let s = 0; for (let i = from; i < from + n; i++) { s += await play(i, failing, strict); cleanup(); vi.restoreAllMocks(); _resetStore(); _resetWants(); _resetFeeds(); } return s; };
  it("slow, seeds 50001-50080", async () => { expect(await runs(50_001, 80, false, false)).toBeGreaterThan(2_000); }, 280_000);
  it("slow and refusing, seeds 60001-60080", async () => { expect(await runs(60_001, 80, true, false)).toBeGreaterThan(1_000); }, 280_000);
  it("strict mode, seeds 70001-70030", async () => { expect(await runs(70_001, 30, true, true)).toBeGreaterThan(300); }, 280_000);
});
