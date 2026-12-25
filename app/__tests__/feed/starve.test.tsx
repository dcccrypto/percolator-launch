// @vitest-environment jsdom
/**
 * Whatever the feed does and however slow the RPC is, a number on a ticket page is young, or the page says how old it is, or it is not shown. The chain's answer here IS the time it was asked,
 * so the age of what is on screen is measured, not taken from the code's own books. Every run is fixed by its seed (named in the failure).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, setConnected, setPageDex, setTransport } from "@/lib/feed/store";
import { FEED_FAILED_GAP_MS, FEED_READ_GAP_MS, HOLD_SLACK_MS, TICKET_LATE_MS } from "@/lib/feed/limits";
import { DUE_TICK_MS, ReadBook } from "@/lib/feed/reads";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { LEAN_POLL_OPTS } from "@/lib/engine/poll";
import { usePolled, type PollOpts } from "@/hooks/lean/usePolled";
import { useLeanData } from "@/hooks/lean/useLeanEngine";

const h = vi.hoisted(() => ({ read: null as any }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<any>()), readMarketItems: (...a: unknown[]) => h.read(...a) }));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const beat = (o: { dex?: string; ws?: "up" | "down" } = {}) => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up", ...o });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey, M = Keypair.generate().publicKey;
const TICKET = { list: true, account: true }, DISPLAY = { list: false, account: false };

beforeEach(() => { vi.useFakeTimers(); _resetStore(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "" }) }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); _resetFeeds(); _resetStore(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });

/** one random run of 4 minutes; `failing` = the RPC also refuses calls, in phases */
async function play(seed: number, failing: boolean): Promise<{ shown: number }> {
  const r = rng(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const maxRead = pick([200, 1_500, 3_000, 6_000]), idle = r() < 0.5;
  let me: PublicKey | null = A, ticket = false, down = false; const running = new Map<string, number>(); let most = 0;
  const rpc = <T,>(key: string, v: () => T): Promise<T> => {
    const n = (running.get(key) ?? 0) + 1; running.set(key, n); most = Math.max(most, n);
    const x = v(), bad = down || (failing && r() < 0.15);
    return new Promise<T>((ok, no) => setTimeout(() => { running.set(key, running.get(key)! - 1); if (bad) no(new Error("429")); else ok(x); }, 20 + r() * (maxRead - 20)));
  };
  const acct = (o: PublicKey) => ({ address: o, owner: o, equity: BigInt(Date.now()), capital: 1n, lockedMargin: 0n, totalInitialMargin: idle ? 0n : 1n, positions: idle ? [] : [{ marketId: "m", marketAddress: M.toBase58() }] });
  const adapter = { getMarkets: () => rpc(me ? "list" : "visitor list", () => [{ at: Date.now() }]), findAccount: (o: PublicKey) => rpc(`acct:${o.toBase58()}`, () => acct(o)), quoteTokenAccount: async (o: PublicKey) => o } as never;
  const conn = { getTokenAccountBalance: (o: PublicKey) => rpc(`bal:${o.toBase58()}`, () => ({ value: { amount: String(Date.now()) } })) } as never;
  h.read = (_c: unknown, o: PublicKey | null) => rpc(`limits:${o?.toBase58()}`, () => [{ address: M, label: "M", markPrice: BigInt(Date.now()), position: null, listed: true, funding: { kind: "none" } }]);
  const ctx = { conn: {}, dep: {} } as never;
  const hook = renderHook(({ me, ticket }: { me: PublicKey | null; ticket: boolean }) => {
    const data = useLeanData(adapter, conn, me, undefined, ticket ? TICKET : DISPLAY); return { data, m: useMarketLimits(ctx, me, undefined, { ticket, maySlow: !!data.idle }) };
  }, { wrapper: wrap, initialProps: { me: A as PublicKey | null, ticket: r() < 0.5 } });
  let shown = 0; const go = () => hook.rerender({ me, ticket });
  const mode = pick(["storm", "mixed", "calm"] as const), log: string[] = [];
  const events: [string, () => void][] = [
    ["own", () => applyFeedEvent({ kind: "trade", row: { trader: (me ?? A).toBase58() } })], ["reset", () => applyFeedEvent({ kind: "reset" })],
    ["mark", () => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: M.toBase58(), markE6: String(1 + Math.floor(r() * 1e6)), ageMs: 1 }] })],
    ["drop", () => setConnected(false)], ["open", () => { setConnected(true); beat(); }], ["ws down", () => beat({ ws: "down" })],
    ["hub restart", () => { setConnected(false); setConnected(true); applyFeedEvent({ kind: "reset" }); beat(); }],
    ["wallet", () => { me = pick([A, B, null]); go(); }], ["page", () => { ticket = !ticket; go(); }], ["rpc", () => { down = failing && r() < 0.5; }],
  ];
  const check = () => {
    if (!ticket || !me) return;
    const now = Date.now(), { data, m } = hook.result.current, late = [data.overdue!(now), m.overdue!(now)].some((x) => x !== null);
    const seen: [string, number, number | undefined][] = [["account", 10_000, data.account ? Number(data.account.equity) : undefined], ["base list", 10_000, (data.markets?.[0] as { at?: number } | undefined)?.at], ["balance", 30_000, typeof data.tokenBalance === "bigint" ? Number(data.tokenBalance) : undefined], ["limits list", 30_000, m.items?.[0] ? Number(m.items[0].markPrice) : undefined]];
    for (const [name, old, at] of seen) {
      if (at === undefined) continue; shown++;
      // the RPC answers: old interval + one read + the queue. It also refuses: the interval and the time for the retries, then the strip
      const max = failing ? old + TICKET_LATE_MS : old + maxRead + HOLD_SLACK_MS + 2 * DUE_TICK_MS, age = now - at;
      if (age > max && !(failing && late)) throw new Error(`seed ${seed} ${mode} read<=${maxRead}ms: ${name} is ${age} ms old (max ${max}), no strip; ${log.slice(-12).join(", ")}`);
    }
  };
  for (let t = 0; t < 240_000; ) {
    const step = mode === "storm" ? 100 + r() * 900 : mode === "mixed" ? 100 + r() * 5_000 : 2_000 + r() * 8_000; t += step;
    const [name, fn] = mode === "storm" && r() < 0.8 ? events[Math.floor(r() * 3)] : r() < 0.4 ? (["beat", () => beat()] as [string, () => void]) : pick(events);
    log.push(`${Math.round(t / 100) / 10}s ${name}`); act(fn); check(); await wait(step); check();
  }
  // and it does not hide behind "loading": once the RPC answers everything is on screen and current
  down = false; me = me ?? A; ticket = true; go(); failing = false; await wait(90_000); check(); const e = hook.result.current;
  if (e.data.account == null || e.data.tokenBalance == null || !e.data.markets || !e.m.items || e.data.overdue!(Date.now()) !== null || e.m.overdue!(Date.now()) !== null) throw new Error(`seed ${seed}: not everything is back`);
  if (most > 1) throw new Error(`seed ${seed}: ${most} reads of one key at the same time (a feed event ran over a read)`);
  hook.unmount(); return { shown };
}

describe("a ticket number is young, or its age is said, or it is not shown", () => {
  const runs = async (from: number, n: number, failing: boolean) => { let shown = 0; for (let s = from; s < from + n; s++) { shown += (await play(s, failing)).shown; cleanup(); _resetStore(); _resetFeeds(); } return shown; };
  it("random events, RPC slow: at most the old interval + one read + the queue, without help from the strip", async () => { expect(await runs(1, 60, false)).toBeGreaterThan(5_000); }, 120_000);
  it("random events, RPC slow and refusing: the old interval + the retries, or the strip", async () => { expect(await runs(1_001, 60, true)).toBeGreaterThan(3_000); }, 120_000);
});

describe("the feed's own reads", () => {
  const use = (read: () => Promise<unknown>, p: PollOpts = { oldMs: 600_000 }) => renderHook(({ k, p }: { k: string; p: PollOpts }) => usePolled<unknown>(k, k, read, LEAN_POLL_OPTS, p), { wrapper: wrap, initialProps: { k: "A", p } });
  it("a hundred kicks during one read are one read more, and it starts after that one ended", async () => {
    const at: number[] = []; const r = use(() => { at.push(Date.now()); return new Promise((ok) => setTimeout(() => ok({ n: at.length }), 3_000)); });
    await wait(100); for (let i = 0; i < 100; i++) act(() => r.result.current.kick()); expect(at).toHaveLength(1);
    await wait(2_950); expect(r.result.current.data).toEqual({ n: 1 }); expect(at).toHaveLength(2); expect(at[1] - at[0]).toBeGreaterThanOrEqual(3_000);
    await wait(30_000); expect(at).toHaveLength(2);
  });
  it("two such reads have a pause between them, and after a failure a longer one; none is forgotten", async () => {
    let ok = true; const at: number[] = []; const r = use(async () => { at.push(Date.now()); if (!ok) throw new Error("429"); return { n: at.length }; });
    await wait(5_000); act(() => r.result.current.kick()); await wait(0); expect(at).toHaveLength(2);
    act(() => r.result.current.kick()); await wait(FEED_READ_GAP_MS - 200); expect(at).toHaveLength(2); await wait(1_300); expect(at).toHaveLength(3);
    ok = false; await wait(5_000); act(() => r.result.current.kick()); await wait(100); expect(at).toHaveLength(4);
    const n = at.length; for (let i = 0; i < FEED_FAILED_GAP_MS / 1_000 - 1; i++) { act(() => r.result.current.kick()); await wait(1_000); } expect(at.length - n).toBeLessThanOrEqual(1); // SWR's own retry only
    ok = true; await wait(12_000); expect(r.result.current.data).toEqual({ n: at.length }); 
  });
  it("many failures from many kicks leave one chain of retries, not one each", async () => {
    let n = 0; const r = use(async () => { n++; throw new Error("429"); }); for (let i = 0; i < 60; i++) { act(() => r.result.current.kick()); await wait(1_000); }
    expect(n).toBeLessThanOrEqual(14);
  });
  it("asked for while another wallet is on screen: read when this one is back, and the other key is not read for it", async () => {
    const seen: string[] = []; const r = renderHook(({ k }) => usePolled<unknown>(k, k, async () => { seen.push(k); return { k }; }, LEAN_POLL_OPTS, { oldMs: 600_000 }), { wrapper: wrap, initialProps: { k: "A" } });
    await wait(5_000); const old = r.result.current; r.rerender({ k: "B" }); await wait(5_000); const n = seen.length; act(() => { old.kick(); old.put({ k: "A2" }); old.amend(() => ({ k: "A3" })); }); await wait(5_000);
    expect(seen).toHaveLength(n); expect(r.result.current.data).toEqual({ k: "B" });
    r.rerender({ k: "A" }); await wait(3_000); expect(seen.slice(n)).toContain("A"); expect(r.result.current.data).toEqual({ k: "A" });
  });
  it("a value the caller read itself has an age at once, also when it threw the first read away", async () => {
    let ok = true; const r = use(() => new Promise((y, no) => setTimeout(() => (ok ? y({ n: 1 }) : no(new Error("rpc"))), 2_000)), { oldMs: 10_000 });
    await wait(500); act(() => r.result.current.put({ n: 9 })); expect(r.result.current.data).toEqual({ n: 9 }); expect(r.result.current.readAt()).toBe(Date.now());
    ok = false; await wait(60_000); expect(r.result.current.data).toEqual({ n: 9 }); expect(r.result.current.overdue(Date.now())).toBeGreaterThan(50_000);
  });
  it("the book: an answer that SWR did not take has no age; a write during a read asks for another", async () => {
    const b = new ReadBook(); let end!: () => void; const p = b.run("k", () => new Promise<void>((r) => { end = r; })); b.wrote("k"); expect(b.get("k").asked).toBe(true); end(); await p; expect(b.get("k").okAt).toBeNull();
  });
});

describe("another deployment's hub", () => {
  it("its rows and marks are dropped, also those that came before this page knew its own deployment", () => {
    const got: string[] = []; act(() => { setTransport("hub"); setConnected(true); beat({ dex: "B" }); });
    applyFeedEvent({ kind: "marks", asOf: 1, marks: [{ market: "M", markE6: "5", ageMs: 1 }] });
    return import("@/lib/feed/store").then((s) => {
      s.onFeedRow(() => got.push("row")); s.onFeedReset(() => got.push("reset")); expect(s.getFeed().marks.size).toBe(1);
      setPageDex("A"); expect(s.getFeed().marks.size).toBe(0); expect(got).toEqual(["reset"]);
      applyFeedEvent({ kind: "marks", asOf: 1, marks: [{ market: "M", markE6: "5", ageMs: 1 }] }); applyFeedEvent({ kind: "trade", row: {} }); expect(s.getFeed().marks.size).toBe(0); expect(got).toEqual(["reset"]);
      beat({ dex: "A" }); applyFeedEvent({ kind: "trade", row: {} }); expect(got).toEqual(["reset", "row"]);
    });
  });
});
