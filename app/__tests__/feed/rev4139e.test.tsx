// @vitest-environment jsdom
/** Fifth review of #4139 (head 74cb29478). "RED" states the claimed rule; "control" is the same run without the cause; "measured" only bounds what happens. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync } from "node:fs";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import useSWR, { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, feedDroppedAt, feedQuietSince, feedResetAt, isLive, setConnected } from "@/lib/feed/store";
import { DROP_GRACE_MS, TICKET_LATE_MS } from "@/lib/feed/limits";
import { _resetWants } from "@/lib/feed/wants";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { __resetLiveClientForTest } from "@/lib/live/client";
import { LEAN_POLL_OPTS, invalidateReads } from "@/lib/engine/poll";
import { __resetSnapshotForTest, pageSnapshotFetch, rpcKey, setVisitorReads } from "@/lib/engine/snapshot";
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { ListReadAt, MarkPx } from "@/components/lean/app/displayMarks";
import { DataAgeStrip } from "@/components/lean/app/DataAgeStrip";

const h = vi.hoisted(() => ({ read: null as any }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<any>()), readMarketItems: (...a: unknown[]) => h.read(...a) }));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

const LOG = "/tmp/rev4139e.txt", note = (s: string) => appendFileSync(LOG, `${s}\n`);
const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const beat = (ws: "up" | "down" = "up") => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const later = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
const rng = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey, M = Keypair.generate().publicKey, CTX = { conn: {}, dep: {} } as never;
const item = (markPrice: bigint) => ({ address: M, label: "M", markPrice, position: null, listed: true, funding: { kind: "none" } });
const push = (usd: number, ageMs: number) => applyFeedEvent({ kind: "marks", asOf: Date.now(), marks: [{ market: M.toBase58(), markE6: String(BigInt(Math.round(usd * 1e6))), ageMs }] });

beforeEach(() => { vi.useFakeTimers(); __resetSnapshotForTest(); __resetLiveClientForTest(); _resetStore(); _resetWants(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "" }) }))); });
afterEach(() => { cleanup(); __resetSnapshotForTest(); __resetLiveClientForTest(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); _resetFeeds(); _resetStore(); _resetWants(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; delete process.env.NEXT_PUBLIC_LIVE_WS_URL; });

/** the real list hook, the real price text, the real strip, on a display page */
function Page({ owner }: { owner: PublicKey | null }) {
  if (setVisitorReads(!owner)) invalidateReads(); // as LeanAppProvider does
  const m = useMarketLimits(CTX, owner, undefined, { ticket: false, maySlow: true });
  return <ListReadAt.Provider value={() => m.readAt?.() ?? null}><DataAgeStrip overdue={m.overdue} waiting={m.waiting} />{m.items?.[0] ? <b data-testid="px"><MarkPx it={m.items[0]} /></b> : null}</ListReadAt.Provider>;
}
const mount = (owner: PublicKey | null) => { const store = new Map(), ui = (o: PublicKey | null) => <SWRConfig value={{ provider: () => store }}><Page owner={o} /></SWRConfig>, r = render(ui(owner)); return { ...r, go: (o: PublicKey | null) => r.rerender(ui(o)), px: () => r.container.querySelector("[data-testid=px]")?.textContent ?? null, strip: () => !!r.queryByTestId("data-age-strip") }; };

describe("E1 the 20 s grace after a reset or a drop hides the strip for a number that was never stretched", () => {
  /** a live server whose socket stays open `openFor` ms; it answers "feed on" with the beat and the marks, as lib/live/server.ts does */
  const flappy = (openFor: number) => class {
    static made = 0; onopen: (() => void) | null = null; onclose: (() => void) | null = null; onerror: (() => void) | null = null; onmessage: ((e: { data: string }) => void) | null = null; t: ReturnType<typeof setInterval> | null = null;
    constructor() { flappyMade.n++; setTimeout(() => { this.onopen?.(); setTimeout(() => { this.close(); this.onclose?.(); }, openFor); }, 100); }
    say(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
    send(raw: string) { const m = JSON.parse(raw); if (m.t !== "feed" || !m.on || this.t) return; const bt = () => this.say({ t: "bt", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" }); setTimeout(() => { bt(); this.say({ t: "mk", d: [] }); }, 50); this.t = setInterval(bt, 5_000); }
    close() { if (this.t) clearInterval(this.t); }
  };
  const flappyMade = { n: 0 };
  /** one good read, then the RPC refuses everything. Returns the age (from the read) at which the strip first came up, and for how long an over-limit number stood there without it */
  async function run(owner: PublicKey | null, openFor: number | null): Promise<{ first: number | null; silent: number; sockets: number }> {
    flappyMade.n = 0; if (openFor !== null) { process.env.NEXT_PUBLIC_LIVE_WS_URL = "wss://live.test"; vi.stubGlobal("WebSocket", flappy(openFor)); }
    let ok = true; h.read = async () => { if (!ok) throw new Error("429"); return [item(100_000_000n)]; };
    const p = mount(owner), t0 = Date.now(), limit = owner ? 120_000 : 65_000; await wait(1_000); ok = false; let first: number | null = null, silent = 0;
    while (Date.now() - t0 < 400_000) { await wait(1_000); const age = Date.now() - t0; expect(p.px()).toBe("$100.00"); if (p.strip()) first ??= age; else if (age > limit + 6_000) silent++; }
    p.unmount(); return { first, silent, sockets: flappyMade.n };
  }
  it.each([["wallet", A, 126_000], ["visitor", null, 71_000]] as const)("control, %s: no live server: the strip is up when the limit is passed", async (_n, o, by) => { const x = await run(o, null); note(`E1 control ${_n} ${JSON.stringify(x)}`); expect(x.first).toBeLessThanOrEqual(by); expect(x.silent).toBe(0); });
  it.each([["wallet", A, 3_000], ["visitor", null, 3_000], ["wallet", A, 9_000], ["visitor", null, 9_000]] as const)("RED, %s: the same while the live socket opens and drops (3rd value: ms the socket stays open): no strip over a number that is over its limit", async (n, o, ms) => { const x = await run(o, ms); note(`E1 ${n} open ${ms} ${JSON.stringify(x)}`); expect(x.silent, JSON.stringify(x)).toBe(0); });
});

describe("E2 an older pushed mark over a newer chain mark, when the indexer does not push the newest change", () => {
  /** M1 is pushed, M2 follows and is not (or is `fixAfter` ms late), then the stretched read brings M2. Seconds the page draws M1 after M2 is on the chain */
  async function run(owner: PublicKey | null, m1: number, m2: number, fixAfter: number | null): Promise<{ secs: number; strip: boolean }> {
    let mark = 100; const starts: number[] = []; h.read = async () => { starts.push(Date.now()); return [item(BigInt(mark * 1e6))]; };
    const p = mount(owner); act(() => { setConnected(true); }); let next = 0;
    const sec = async () => { if (Date.now() >= next) { act(() => beat()); next = Date.now() + 5_000; } await wait(1_000); };
    const slow = owner ? 300_000 : 245_000; while (starts.length < 2 || Date.now() - starts.at(-1)! < 100_000) await sec();
    const last = starts.at(-1)!, due = last + slow; while (Date.now() < due - m1) await sec(); act(() => { mark = 90; push(90, 0); });
    while (Date.now() < due - m2) await sec(); mark = 80; const at = Date.now(); let secs = 0, strip = false, fixed = false;
    while (Date.now() - at < 400_000) { if (fixAfter !== null && !fixed && Date.now() - at >= fixAfter) { fixed = true; act(() => push(80, fixAfter)); } await sec(); if (p.px() === "$90.00") { secs++; strip ||= p.strip(); } }
    return { secs, strip };
  }
  it.each([["wallet", A, 5_000, 2_000], ["visitor", null, 50_000, 2_000]] as const)("measured, %s: the change is never pushed", async (n, o, a, b) => { const x = await run(o, a, b, null); note(`E2 ${n} never pushed ${JSON.stringify(x)}`); expect(x.secs).toBeLessThanOrEqual(310); });
  it.each([["wallet", A, 5_000, 2_000], ["visitor", null, 50_000, 2_000]] as const)("%s: the indexer's own 30 s sample finds it: right within the old 30 s and a little", async (n, o, a, b) => { const x = await run(o, a, b, 31_000); note(`E2 ${n} sampled ${JSON.stringify(x)}`); expect(x.secs).toBeLessThanOrEqual(33); });
});

describe("E3 the wallet goes and comes back during one of its reads", () => {
  /** the file is 35 s old; the mark moved from 100 to 80 thirty seconds ago */
  const setup = () => {
    const params = ["K"], t0 = Date.now(), inner = (async (_u: unknown, i: RequestInit) => new Response(JSON.stringify({ id: JSON.parse(String(i.body)).id, result: "80000000" }))) as unknown as typeof fetch;
    vi.stubGlobal("fetch", vi.fn(async (u: string) => (String(u).includes("/api/lean/snapshot") ? new Response(JSON.stringify({ v: 1, at: t0 - 35_000, entries: { [rpcKey("getAccountInfo", params)]: "100000000" } }), { headers: { date: new Date().toUTCString() } }) : { ok: true, json: async () => ({ url: "" }) })));
    const f = pageSnapshotFetch(inner); return async () => { await later(5_000); /* the scans, on a slow RPC */ const j = await (await f("rpc", { method: "POST", body: JSON.stringify({ id: 1, method: "getAccountInfo", params }) })).json(); await later(5_000); return [item(BigInt(j.result))]; };
  };
  const steps = async (go: (o: PublicKey | null) => void) => { await wait(4_000); act(() => go(null)); await wait(3_000); act(() => go(A)); await wait(4_000); };
  it("measured: how long the wallet is shown the visitor's file, and whether the page knows", async () => {
    h.read = setup(); const p = mount(A); await steps(p.go); let secs = 0, strip = false; for (let i = 0; i < 120; i++) { if (p.px() === "$100.00") { secs++; strip ||= p.strip(); } await wait(1_000); }
    note(`E3 new ${JSON.stringify({ secs, strip })}`); expect(secs).toBeLessThanOrEqual(35);
  });
  it("control: plain SWR with the old options (before the PR) does the same", async () => {
    const read = setup(), store = new Map(); const r = renderHook(({ o }: { o: PublicKey | null }) => { if (setVisitorReads(!o)) invalidateReads(); return useSWR(["l", o?.toBase58() ?? null], read, { ...LEAN_POLL_OPTS, refreshInterval: 30_000 }).data; }, { wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => store }}>{children}</SWRConfig>, initialProps: { o: A as PublicKey | null } });
    await steps((o) => r.rerender({ o })); let secs = 0; for (let i = 0; i < 120; i++) { if (r.result.current?.[0]?.markPrice === 100_000_000n) secs++; await wait(1_000); } note(`E3 old ${secs}`); expect(secs).toBeGreaterThan(0);
  });
  it("a visitor who connects during a read never sees that read as the wallet's", async () => {
    h.read = setup(); const p = mount(null); await wait(6_000); act(() => p.go(A)); for (let i = 0; i < 60; i++) { await wait(1_000); expect(p.px()).not.toBe("$100.00"); } expect(p.px()).toBe("$80.00");
  });
});

it("E4 measured: a laptop wakes with old frames still in its socket: the old mark is gone when the feed is no longer heard", async () => {
  let mark = 100; h.read = async () => [item(BigInt(mark * 1e6))]; const p = mount(A); act(() => { setConnected(true); beat(); }); await wait(2_000);
  mark = 80; vi.setSystemTime(Date.now() + 600_000); act(() => { beat(); push(90, 100); }); let secs = 0; for (let i = 0; i < 60; i++) { await wait(1_000); if (p.px() === "$90.00") secs++; }
  note(`E4 ${secs}`); expect(secs).toBeLessThanOrEqual(16); expect(p.px()).toBe("$80.00");
});

describe("E5 random runs of what the page DRAWS: chain, lagging RPC, visitor files of 0 to 38 s, refusals, slow reads, drops, resets, wallet switches", () => {
  async function play(seed: number): Promise<{ drawn: number; live: number; hidden: number }> {
    const r = rng(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)], t0 = Date.now();
    const maxStep = pick([100, 3_000, 20_000, 60_000]), pBad = pick([0, 0.4, 0.85]), pFile = pick([0, 0.3, 1]), every = pick([8_000, 60_000, 200_000]), calm = r() < 0.5;
    const hist: [number, number][] = [[t0 - 1e7, 1000]], params = ["K"], markAt = (t: number) => { let v = 1000; for (const [x, m] of hist) if (x <= t) v = m; return v; }, until = (v: number) => { const i = hist.findIndex((x) => x[1] === v); return i === hist.length - 1 ? Infinity : hist[i + 1][0]; };
    vi.stubGlobal("fetch", vi.fn(async (u: string) => { if (!String(u).includes("/api/lean/snapshot")) return { ok: true, json: async () => ({ url: "" }) }; const age = r() * 38_000, at = Date.now() - age, bad = r() < pFile, body = JSON.stringify({ v: 1, at, entries: { [rpcKey("getAccountInfo", params)]: String(markAt(at)) } }), date = new Date(Date.now()).toUTCString(); await later(r() * 3_000); return bad ? new Response("", { status: 503 }) : new Response(body, { headers: { date } }); }));
    const inner = (async (_u: unknown, i: RequestInit) => { const v = markAt(Date.now() - r() * 3_000), bad = r() < pBad; await later(20 + r() * maxStep); if (bad) throw new Error("429"); return new Response(JSON.stringify({ id: JSON.parse(String(i.body)).id, result: String(v) })); }) as unknown as typeof fetch;
    const f = pageSnapshotFetch(inner), ask = async () => Number((await (await f("rpc", { method: "POST", body: JSON.stringify({ id: 1, method: "getAccountInfo", params }) })).json()).result);
    h.read = async () => { await later(r() * maxStep); const v = await ask(); await later(r() * maxStep); return [item(BigInt(v) * 1_000_000n)]; };
    let me: PublicKey | null = pick([A, null]), up = false, upAt = 0, nextMove = t0 + r() * every, nextBeat = 0, drawn = 0, liveN = 0, hidden = 0; const log: string[] = [];
    const p = mount(me); const open = () => { if (up) return; const again = upAt > 0; up = true; upAt = Date.now(); act(() => { setConnected(true); if (again) applyFeedEvent({ kind: "reset" }); beat(); const l = hist.at(-1)!; push(l[1], Date.now() - l[0]); }); nextBeat = Date.now() + 5_000; };
    const drop = () => { if (!up) return; up = false; act(() => setConnected(false)); };
    open();
    for (let s = 0; s < 1_500; s++) {
      const now = Date.now();
      if (now >= nextMove) { nextMove = now + 1_000 + r() * 2 * every; const v = 1000 + hist.length, lag = r() * 1_500; hist.push([now, v]); setTimeout(() => { if (up) push(v, lag); }, lag); log.push(`${s} mark ${v}`); }
      if (up && now >= nextBeat) { act(() => beat()); nextBeat = now + 5_000; }
      const e = r(); if (e < (calm ? 0.001 : 0.01)) { log.push(`${s} drop`); drop(); } else if (!up && e < 0.1) { log.push(`${s} open`); open(); } else if (up && e < (calm ? 0.002 : 0.015)) { log.push(`${s} reset`); act(() => applyFeedEvent({ kind: "reset" })); } else if (e > 0.997) { me = pick([A, B, null]); log.push(`${s} ${me ? "wallet" : "visitor"}`); act(() => p.go(me)); }
      await wait(1_000);
      const t = p.px(); if (t === null) continue; drawn++; const v = Number(t.replace(/[^0-9.]/g, "")), n = Date.now(), old = Math.max(0, n - until(v)), strip = p.strip();
      const fail = (w: string) => { throw new Error(`seed ${seed} step<=${maxStep} bad=${pBad} file=${pFile} every=${every}: ${w}; drawn ${v}, wrong for ${old} ms, ${me ? "wallet" : "visitor"}; ${log.slice(-12).join(", ")}`); };
      if (up && n - upAt > 6_000 && isLive()) { liveN++; if (old > 4_000) fail("live feed, every change pushed, and an old mark is drawn"); }
      const spare = feedQuietSince() !== null || n - Math.max(feedDroppedAt(), feedResetAt()) < DROP_GRACE_MS + 6_000;
      if (!strip && old > 372_000) fail("over six minutes and no strip"); if (!strip && old > 135_000) { if (spare) hidden++; else fail("over its limit, no feed, no strip"); }
    }
    up = false; /* a push of this run must not land in the next one */ p.unmount(); return { drawn, live: liveN, hidden };
  }
  it.each([[7_310_001, 40], [7_420_001, 40], [7_530_001, 40], [7_640_001, 40]])("seeds from %i, %i runs of 25 min", async (from, n) => { const s = { drawn: 0, live: 0, hidden: 0 }; for (let i = from; i < from + n; i++) { const x = await play(i); s.drawn += x.drawn; s.live += x.live; s.hidden += x.hidden; cleanup(); __resetSnapshotForTest(); _resetStore(); _resetWants(); _resetFeeds(); } note(`E5 from ${from} ${JSON.stringify(s)}`); expect(s.drawn).toBeGreaterThan(10_000); expect(s.live).toBeGreaterThan(3_000); }, 600_000);
});

describe("E6 random runs of the numbers behind tickets: reads up to 299 s, up to half never end, 85 % refusals, bursts of 400, flapping socket, visitor <-> wallet, own trades", () => {
  async function play(seed: number): Promise<{ shown: number; visitor: number; own: number }> {
    const r = rng(seed), pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
    const maxRead = pick([500, 8_000, 45_000, 150_000, 299_000]), pBad = pick([0, 0.6, 0.85]), pHang = pick([0, 0.2, 0.5]), idle = r() < 0.6;
    let me: PublicKey | null = pick([A, null]), ticket = r() < 0.7, calm = false, refreshed = false, most = 0, own = 0, shown = 0, visitor = 0, blank = 0; const running = new Map<string, number>(), log: string[] = [];
    const rpc = <T,>(key: string, v: () => T): Promise<T> => { const n = (running.get(key) ?? 0) + 1; running.set(key, n); if (!refreshed) most = Math.max(most, n); const x = v(), bad = !calm && r() < pBad, hang = !calm && r() < pHang, done = () => running.set(key, running.get(key)! - 1); return new Promise<T>((ok, no) => { if (hang) { setTimeout(done, 299_900); return; } setTimeout(() => { done(); if (bad) no(new Error("429")); else ok(x); }, calm ? 200 : 20 + r() * maxRead); }); };
    const acct = (o: PublicKey) => ({ address: o, owner: o, equity: BigInt(Date.now()), capital: 1n, lockedMargin: 0n, totalInitialMargin: idle ? 0n : 1n, positions: idle ? [] : [{ marketId: "m", marketAddress: M.toBase58() }] });
    const adapter = { getMarkets: () => rpc(me ? "list" : "vlist", () => [{ at: Date.now() }]), findAccount: (o: PublicKey) => rpc(`a:${o.toBase58()}`, () => acct(o)), quoteTokenAccount: async (o: PublicKey) => o } as never;
    const conn = { getTokenAccountBalance: (o: PublicKey) => rpc(`b:${o.toBase58()}`, () => ({ value: { amount: String(Date.now()) } })) } as never;
    h.read = (_c: unknown, o: PublicKey | null) => rpc(`l:${o?.toBase58()}`, () => [{ ...item(BigInt(Date.now())), label: o?.toBase58() ?? "visitor" }]);
    const store = new Map(), hook = renderHook(({ me, ticket }: { me: PublicKey | null; ticket: boolean }) => { const data = useLeanData(adapter, conn, me, undefined, { list: ticket, account: ticket }); return { data, m: useMarketLimits(CTX, me, undefined, { ticket, maySlow: !!data.idle }) }; }, { wrapper: ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => store }}>{children}</SWRConfig>, initialProps: { me, ticket } });
    const go = () => { blank = 0; hook.rerender({ me, ticket }); };
    const ev: [string, () => void][] = [
      ["own row", () => applyFeedEvent({ kind: "trade", row: { trader: (me ?? A).toBase58() } })], ["reset", () => applyFeedEvent({ kind: "reset" })], ["mark", () => push(1 + r() * 9, 1)], ["burst", () => { for (let i = 0; i < 400; i++) ev[i % 3][1](); }],
      ["flap", () => { for (let i = 0; i < 5; i++) { setConnected(false); setConnected(true); applyFeedEvent({ kind: "reset" }); beat(); } }], ["drop", () => setConnected(false)], ["open", () => { setConnected(true); beat(); }], ["ws", () => beat("down")],
      ["wallet", () => { me = pick([A, B]); go(); }], ["visitor", () => { me = me ? null : A; go(); }], ["page", () => { ticket = !ticket; go(); }], ["own trade", () => { if (!me) return; own++; refreshed = true; if (r() < 0.5) hook.result.current.data.seedAccount(acct(me) as never); void hook.result.current.data.refresh(); void hook.result.current.m.refresh(); }],
    ];
    const fail = (w: string) => { throw new Error(`seed ${seed} read<=${maxRead} bad=${pBad} hang=${pHang} idle=${idle}: ${w}; ${log.slice(-12).join(", ")}`); };
    const check = () => {
      const n = Date.now(), { data, m } = hook.result.current, k = me?.toBase58() ?? "visitor", late = [data.overdue!(n), m.overdue!(n)].some((x) => x !== null), waits = [data.waiting!(n), m.waiting!(n)].some((x) => x !== null);
      if (me && data.account && !data.account.owner.equals(me)) fail("another wallet's account"); if (!me && (data.account || data.tokenBalance)) fail("a visitor sees an account"); if (m.items?.[0] && m.items[0].label !== k) fail("another reader's list");
      const spare = feedQuietSince() !== null || n - Math.max(feedDroppedAt(), feedResetAt()) < DROP_GRACE_MS, display = spare ? 360_000 : 120_000;
      const seen: [string, number, number | undefined][] = [["account", 10_000, me && data.account ? Number(data.account.equity) : undefined], ["base", 10_000, (data.markets?.[0] as { at?: number } | undefined)?.at], ["balance", 30_000, me && typeof data.tokenBalance === "bigint" ? Number(data.tokenBalance) : undefined], ["limits", 30_000, m.items?.[0] ? Number(m.items[0].markPrice) : undefined]];
      let none = false; for (const [name, old, at] of seen) { if (at === undefined) { if (me || name === "base" || name === "limits") none = true; continue; } if (me) shown++; else visitor++; const age = n - at, max = me ? (ticket ? old + TICKET_LATE_MS : display) : (ticket ? 120_000 : display) - 55_000; if (age > max + 50 && !late) fail(`${name} ${age} ms old, max ${max}, not reported (ticket ${ticket}, ${k})`); }
      if (none) { blank ||= n; if (n - blank > TICKET_LATE_MS + 100 && !waits && !late) fail("nothing on screen, not said"); } else blank = 0;
    };
    for (let t = 0; t < 900_000;) { const step = r() < 0.5 ? 50 + r() * 1_500 : 2_000 + r() * 20_000; t += step; const [name, fn] = r() < 0.3 ? (["beat", () => beat()] as [string, () => void]) : pick(ev); log.push(`${Math.round(t / 1_000)}s ${name}`); act(fn); check(); for (let s = step; s > 0; s -= 3_000) { await wait(Math.min(s, 3_000)); check(); } }
    if (most > 1) fail(`${most} reads of one key without an own action`);
    calm = true; me = B; ticket = true; go(); await act(async () => { void hook.result.current.data.refresh(); void hook.result.current.m.refresh(); }); await wait(2_000); const e = hook.result.current, n = Date.now();
    if (!e.data.account || e.data.tokenBalance == null || !e.data.markets || !e.m.items || e.data.overdue!(n) !== null || e.m.overdue!(n) !== null) fail("refresh did not bring everything back");
    hook.unmount(); return { shown, visitor, own };
  }
  it.each([[8_110_001, 50], [8_220_001, 50], [8_330_001, 50], [8_440_001, 50]])("seeds from %i, %i runs of 15 min", async (from, n) => { const s = { shown: 0, visitor: 0, own: 0 }; for (let i = from; i < from + n; i++) { const x = await play(i); s.shown += x.shown; s.visitor += x.visitor; s.own += x.own; cleanup(); _resetStore(); _resetWants(); _resetFeeds(); } note(`E6 from ${from} ${JSON.stringify(s)}`); expect(s.shown).toBeGreaterThan(5_000); expect(s.visitor).toBeGreaterThan(1_000); expect(s.own).toBeGreaterThan(100); }, 600_000);
});
