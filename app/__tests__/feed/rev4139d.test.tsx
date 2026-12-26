// @vitest-environment jsdom
/** Fourth review of #4139 (head 86e6f29cd). "Dn RED" states the claimed rule and fails on this head; "control" is the same run with the feed not live (the old interval). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";
import { TICKET_LATE_MS } from "@/lib/feed/limits";
import { _resetWants } from "@/lib/feed/wants";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { __resetSnapshotForTest, pageSnapshotFetch, rpcKey, setVisitorReads } from "@/lib/engine/snapshot";
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { ListReadAt, MarkPx } from "@/components/lean/app/displayMarks";
import { DataAgeStrip } from "@/components/lean/app/DataAgeStrip";

const h = vi.hoisted(() => ({ read: null as any }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<any>()), readMarketItems: (...a: unknown[]) => h.read(...a) }));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const beat = (ws: "up" | "down" = "up") => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey, M = Keypair.generate().publicKey, CTX = { conn: {}, dep: {} } as never;
const item = (markPrice: bigint) => ({ address: M, label: "M", markPrice, position: null, listed: true, funding: { kind: "none" } });

beforeEach(() => { vi.useFakeTimers(); __resetSnapshotForTest(); _resetStore(); _resetWants(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "" }) }))); });
afterEach(() => { cleanup(); __resetSnapshotForTest(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); _resetFeeds(); _resetStore(); _resetWants(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

/** the real list hook, the real price text, the real strip */
function Page({ owner }: { owner: PublicKey | null }) {
  const m = useMarketLimits(CTX, owner, undefined, { ticket: false, maySlow: true });
  return <ListReadAt.Provider value={() => m.readAt?.() ?? null}><DataAgeStrip overdue={m.overdue} waiting={m.waiting} />{m.items?.[0] ? <b data-testid="px"><MarkPx it={m.items[0]} /></b> : null}</ListReadAt.Provider>;
}
const mount = (owner: PublicKey | null) => { const store = new Map(); return render(<SWRConfig value={{ provider: () => store }}><Page owner={owner} /></SWRConfig>); };
/** the chain's mark moves once, `at` ms into the run, and the feed says so at once; how long the page then still draws the old one, and whether the strip was up */
async function wrongFor(owner: PublicKey | null, at: number, live: boolean, chain: { mark: bigint }, before = 0): Promise<{ secs: number; strip: boolean }> {
  if (before) { chain.mark = 80_000_000n; await wait(before); } // the mark moved before the page was opened; the hub sends every mark with its age on connect
  const r = mount(owner), t0 = Date.now(); let secs = 0, strip = false;
  act(() => setConnected(true)); if (before && live) act(() => { beat(); applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: M.toBase58(), markE6: "80000000", ageMs: before }] }); });
  for (let t = 0; t < at + 330_000; t += 1_000) {
    if (live && t % 5_000 === 0) act(() => beat());
    if (t === at && !before) { chain.mark = 80_000_000n; if (live) act(() => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: M.toBase58(), markE6: "80000000", ageMs: 0 }] })); }
    await wait(t0 + t + 1_000 - Date.now());
    if (t >= at && r.container.querySelector("[data-testid=px]")?.textContent === "$100.00") { secs++; strip ||= !!r.queryByTestId("data-age-strip"); }
  }
  r.unmount(); return { secs, strip };
}

describe("D1 the overlay drops a pushed mark because of the time the read ENDED, not the time its data is from", () => {
  /** a visitor's reads come from the server's file (snapshot.ts); the CDN may serve one that is up to 30 s old (route.ts: s-maxage=10, stale-while-revalidate=20) */
  const visitor = (fileAge: number) => {
    const chain = { mark: 100_000_000n }, hist: [number, bigint][] = [], params = ["K"], t0 = Date.now();
    const markAt = (t: number) => { let v = 100_000_000n; for (const [x, m] of hist) if (x <= t) v = m; return v; };
    Object.defineProperty(chain, "mark", { get: () => markAt(Date.now()), set: (m: bigint) => { hist.push([Date.now(), m]); } });
    vi.stubGlobal("fetch", vi.fn(async (u: string) => (String(u).includes("/api/lean/snapshot")
      ? new Response(JSON.stringify({ v: 1, at: Date.now() - fileAge, entries: { [rpcKey("getAccountInfo", params)]: String(markAt(Date.now() - fileAge)) } }), { headers: { date: new Date(Date.now() - fileAge).toUTCString(), age: String(fileAge / 1_000) } })
      : { ok: true, json: async () => ({ url: "" }) }))); void t0;
    setVisitorReads(true);
    const inner = (async (_u: unknown, i: RequestInit) => new Response(JSON.stringify({ id: JSON.parse(String(i.body)).id, result: String(chain.mark) }))) as unknown as typeof fetch;
    const f = pageSnapshotFetch(inner);
    h.read = async () => { const j = await (await f("rpc", { method: "POST", body: JSON.stringify({ id: 1, method: "getAccountInfo", params }) })).json(); return [item(BigInt(j.result))]; };
    return chain;
  };
  it("control: no live feed, a 20 s old file: the old mark is gone after at most the old 30 s and the file's age", async () => { const x = await wrongFor(null, 25_000, false, visitor(20_000)); expect(x.secs).toBeLessThanOrEqual(55); });
  it("RED visitor opens the page with a 20 s old file; the mark moved 10 s before that, and the hub said so", async () => { const x = await wrongFor(null, 0, true, visitor(20_000), 10_000); expect(x.strip || x.secs <= 60, JSON.stringify(x)).toBe(true); });
  it("control: the same page load without a live feed", async () => { const x = await wrongFor(null, 0, false, visitor(20_000), 10_000); expect(x.secs, JSON.stringify(x)).toBeLessThanOrEqual(60); });
  it.each([285_000, 290_000, 295_000])("RED visitor, live feed, 20 s old file, the mark moves at %i ms and is pushed: the page draws the new one within a minute, or the strip is up", async (at) => {
    const x = await wrongFor(null, at, true, visitor(20_000)); expect(x.strip || x.secs <= 60, JSON.stringify(x)).toBe(true);
  });
  it("control: the same with a file that is not old", async () => { const x = await wrongFor(null, 290_000, true, visitor(0)); expect(x.secs).toBeLessThanOrEqual(2); });
  /** wallet: the accounts are answered early in the read, the rest of it waits for a busy RPC */
  const slow = (rest: number) => { const chain = { mark: 100_000_000n }; h.read = async () => { const x = item(chain.mark); await new Promise((ok) => setTimeout(ok, rest)); return [x]; }; return chain; };
  it("RED idle wallet, live feed, a 12 s read whose accounts were answered first, the mark moves meanwhile and is pushed", async () => {
    const x = await wrongFor(A, 305_000, true, slow(12_000)); expect(x.strip || x.secs <= 60, JSON.stringify(x)).toBe(true);
  });
  it("control: the same without a live feed", async () => { const x = await wrongFor(A, 50_000, false, slow(12_000)); expect(x.secs).toBeLessThanOrEqual(60); });
});

describe("D2 a visitor's market lists are not read again on a reset while the feed stays live", () => {
  it.each([["wallet", A], ["visitor", null]] as const)("%s: both lists are read within 5 s of a reset", async (_n, me) => {
    let base = 0, list = 0; h.read = async () => { list++; return [item(1n)]; };
    const adapter = { getMarkets: async () => { base++; return [{ n: base }]; }, findAccount: async () => null, quoteTokenAccount: async (o: PublicKey) => o } as never, conn = { getTokenAccountBalance: async () => ({ value: { amount: "1" } }) } as never, store = new Map();
    renderHook(() => { const d = useLeanData(adapter, conn, me, undefined, { list: false, account: false }); useMarketLimits(CTX, me, undefined, { ticket: false, maySlow: !!d.idle }); }, { wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => store }}>{children}</SWRConfig> });
    act(() => setConnected(true)); for (let i = 0; i < 12; i++) { act(() => beat()); await wait(5_000); }
    const b = base, l = list; act(() => applyFeedEvent({ kind: "reset" })); await wait(5_000); expect({ base: base > b, list: list > l }).toEqual({ base: true, list: true });
  });
});

describe("D3 random runs, harsher: reads up to 280 s, some that never end, 85 % refusals, bursts, wallet switches, own trades during a hung read", () => {
  async function play(seed: number): Promise<{ shown: number; replaced: number }> {
    const r = rng(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
    const maxRead = pick([1_000, 20_000, 90_000, 280_000]), pBad = pick([0, 0.5, 0.85]), pHang = pick([0, 0.1, 0.3]), idle = r() < 0.5;
    let me: PublicKey | null = A, ticket = true, calm = false; const running = new Map<string, number>(); let refreshes = 0, most = 0, replaced = 0;
    const rpc = <T,>(key: string, v: () => T): Promise<T> => {
      const n = (running.get(key) ?? 0) + 1; running.set(key, n); if (!refreshes) most = Math.max(most, n); const x = v(), bad = !calm && r() < pBad, hang = !calm && r() < pHang;
      return new Promise<T>((ok, no) => { if (hang) { setTimeout(() => running.set(key, running.get(key)! - 1), 299_900); return; } setTimeout(() => { running.set(key, running.get(key)! - 1); if (bad) no(new Error("429")); else ok(x); }, calm ? 200 : 20 + r() * maxRead); });
    };
    const acct = (o: PublicKey) => ({ address: o, owner: o, equity: BigInt(Date.now()), capital: 1n, lockedMargin: 0n, totalInitialMargin: idle ? 0n : 1n, positions: idle ? [] : [{ marketId: "m", marketAddress: M.toBase58() }] });
    const adapter = { getMarkets: () => rpc(me ? "list" : "v", () => [{ at: Date.now() }]), findAccount: (o: PublicKey) => rpc(`a:${o.toBase58()}`, () => acct(o)), quoteTokenAccount: async (o: PublicKey) => o } as never;
    const conn = { getTokenAccountBalance: (o: PublicKey) => rpc(`b:${o.toBase58()}`, () => ({ value: { amount: String(Date.now()) } })) } as never;
    h.read = (_c: unknown, o: PublicKey | null) => rpc(`l:${o?.toBase58()}`, () => [{ ...item(BigInt(Date.now())), label: o?.toBase58() }]);
    const store = new Map();
    const hook = renderHook(({ me, ticket }: { me: PublicKey | null; ticket: boolean }) => { const data = useLeanData(adapter, conn, me, undefined, { list: ticket, account: ticket }); return { data, m: useMarketLimits(CTX, me, undefined, { ticket, maySlow: !!data.idle }) }; }, { wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => store }}>{children}</SWRConfig>, initialProps: { me: A as PublicKey | null, ticket: true } });
    const go = () => hook.rerender({ me, ticket }); let shown = 0, blank = 0; const log: string[] = []; const acted = new Map<string, number>(), last = new Map<string, number>();
    const own = () => { if (!me) return; refreshes++; replaced++; const k = me.toBase58(); if (r() < 0.5) hook.result.current.data.seedAccount(acct(me) as never); acted.set(k, Date.now()); void hook.result.current.data.refresh(); void hook.result.current.m.refresh(); };
    const ev: [string, () => void][] = [
      ["own row", () => applyFeedEvent({ kind: "trade", row: { trader: (me ?? A).toBase58() } })], ["reset", () => applyFeedEvent({ kind: "reset" })], ["mark", () => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: M.toBase58(), markE6: String(1 + Math.floor(r() * 1e6)), ageMs: 1 }] })],
      ["burst", () => { for (let i = 0; i < 100; i++) ev[i % 3][1](); }], ["drop", () => setConnected(false)], ["open", () => { setConnected(true); beat(); }], ["ws", () => beat("down")], ["wallet", () => { me = pick([A, B, null]); blank = 0; go(); }], ["page", () => { ticket = !ticket; blank = 0; go(); }], ["own trade", own],
    ];
    const fail = (w: string) => { throw new Error(`seed ${seed} read<=${maxRead} bad=${pBad} hang=${pHang}: ${w}; ${log.slice(-10).join(", ")}`); };
    const check = () => {
      const now = Date.now(), { data, m } = hook.result.current; if (!me) return; const k = me.toBase58();
      const late = [data.overdue!(now), m.overdue!(now)].some((x) => x !== null), waits = [data.waiting!(now), m.waiting!(now)].some((x) => x !== null);
      if (data.account && !data.account.owner.equals(me)) fail("another wallet's account"); if (m.items?.[0] && m.items[0].label !== k) fail("another wallet's list");
      const seen: [string, number, number | undefined][] = [["account", 10_000, data.account ? Number(data.account.equity) : undefined], ["base", 10_000, (data.markets?.[0] as { at?: number } | undefined)?.at], ["balance", 30_000, typeof data.tokenBalance === "bigint" ? Number(data.tokenBalance) : undefined], ["limits", 30_000, m.items?.[0] ? Number(m.items[0].markPrice) : undefined]];
      let none = false;
      for (const [name, old, at] of seen) {
        if (at === undefined) { none = true; last.delete(`${name}:${k}`); continue; } shown++; // (a number that was held back and is shown again on a display page did not land now)
        if (now - at > (ticket ? old + TICKET_LATE_MS : 360_000) + 50 && !late) fail(`${name} ${now - at} ms old, not reported (ticket ${ticket})`);
        // an answer asked for before the user's own action never replaces what is on screen after it
        const id = `${name}:${k}`, before = last.get(id), act0 = acted.get(k); if (name !== "base" && act0 !== undefined && before !== undefined && at !== before && at < act0) fail(`${name}: an answer from ${act0 - at} ms before the own action landed after it`); last.set(id, at);
      }
      if (none) { blank ||= now; if (now - blank > TICKET_LATE_MS + 100 && !waits && !late) fail("nothing on screen, not said"); } else blank = 0;
    };
    for (let t = 0; t < 900_000;) { const step = r() < 0.5 ? 50 + r() * 1_500 : 2_000 + r() * 20_000; t += step; const [name, fn] = r() < 0.3 ? (["beat", () => beat()] as [string, () => void]) : pick(ev); log.push(`${Math.round(t / 1_000)}s ${name}`); act(fn); check(); for (let s = step; s > 0; s -= 3_000) { await wait(Math.min(s, 3_000)); check(); } }
    if (most > 1) fail(`${most} reads of one key without an own action`);
    // the RPC is well again: a hung read holds its key for 5 min at most, or until the user presses refresh
    calm = true; me = A; ticket = true; go(); await act(async () => { void hook.result.current.data.refresh(); void hook.result.current.m.refresh(); }); await wait(2_000); const e = hook.result.current, n = Date.now();
    if (!e.data.account || e.data.tokenBalance == null || !e.data.markets || !e.m.items || e.data.overdue!(n) !== null || e.m.overdue!(n) !== null) fail("refresh did not bring everything back");
    hook.unmount(); return { shown, replaced };
  }
  it.each([[910_001, 40], [920_001, 40], [930_001, 40], [940_001, 40], [950_001, 40]])("seeds from %i, %i runs of 15 min", async (from, n) => { let s = 0, o = 0; for (let i = from; i < from + n; i++) { const x = await play(i); s += x.shown; o += x.replaced; cleanup(); _resetStore(); _resetWants(); _resetFeeds(); } (await import("node:fs")).appendFileSync("/tmp/rev4139d.txt", `from ${from}: numbers checked ${s}, own actions ${o}\n`); expect(s).toBeGreaterThan(5_000); expect(o).toBeGreaterThan(100); }, 300_000);
});
