// @vitest-environment jsdom
/** How old the DATA of a read is: never its end; its start, less what the answer may lag (RPC, shared answers) and, for a visitor, less the age of the server's file. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { _resetStore, applyFeedEvent, setConnected } from "@/lib/feed/store";
import { _resetWants } from "@/lib/feed/wants";
import { _resetFeeds, _setFeedEnv, type FeedSource } from "@/lib/engine/indexer-feed";
import { LEAN_POLL_OPTS } from "@/lib/engine/poll";
import { usePolled, type PollOpts } from "@/hooks/lean/usePolled";
import { ListReadAt, MarkPx } from "@/components/lean/app/displayMarks";
import { getSnapshot } from "@/lib/priceStore/priceStore";
import { __resetSnapshotForTest, pageSnapshotFetch, ROLL_MS, rpcKey, setVisitorReads } from "@/lib/engine/snapshot";

const h = vi.hoisted(() => ({ live: null as any, wallet: null as unknown, read: null as any }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/useLiveMark", () => ({ watchLive: (_k: string, on: (s: unknown) => void) => { h.live = on; return () => {}; }, sharedLiveUrl: () => ({ url: "", settled: true }), sharedLiveClient: () => null }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ account: null, wallet: h.wallet }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<any>()), readMarketItems: (...a: unknown[]) => h.read(...a) }));
import { LeanChart } from "@/components/lean/app/trade/LeanChart";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { useLeanData } from "@/hooks/lean/useLeanEngine";

const FILE = 55_000, A = Keypair.generate().publicKey, M = Keypair.generate().publicKey, CTX = { conn: {}, dep: {} } as never;
const quiet = (): FeedSource => { const s: FeedSource = { addEventListener() {}, close() {}, onopen: null, onerror: null }; queueMicrotask(() => s.onopen?.()); return s; };
const beat = () => applyFeedEvent({ kind: "beat", asOf: Date.now(), slot: 1, passAgeMs: 1, ws: "up" });
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const wrapper = () => { const store = new Map(); return ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => store }}>{children}</SWRConfig>; };
const item = (markPrice: bigint) => ({ address: M, label: "M", markPrice, position: null, listed: true, funding: { kind: "none" } });
beforeEach(() => { vi.useFakeTimers(); h.wallet = null; __resetSnapshotForTest(); _resetStore(); _resetWants(); _resetFeeds(); _setFeedEnv({ open: quiet, visible: () => true }); process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "http://idx.test"; vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ url: "" }) }))); });
afterEach(() => { cleanup(); __resetSnapshotForTest(); vi.unstubAllGlobals(); vi.useRealTimers(); _resetFeeds(); _resetStore(); _resetWants(); delete process.env.NEXT_PUBLIC_LEAN_INDEXER_URL; });
const use = (read: () => Promise<unknown>, p: PollOpts) => renderHook(() => usePolled<any>("A", "A", read, LEAN_POLL_OPTS, p), { wrapper: wrapper() });
const list = (owner: PublicKey | null, ticket: boolean) => renderHook(() => useMarketLimits(CTX, owner, undefined, { ticket, maySlow: true }), { wrapper: wrapper() });
/** a live feed for `ms`; `each` runs every second */
const liveFor = async (ms: number, each: () => void = () => {}) => { act(() => setConnected(true)); for (let t = 0; t < ms; t += 1_000) { if (t % 5_000 === 0) act(() => beat()); await wait(1_000); each(); } };

describe("the pushed mark against the list", () => {
  const shown = (movedBeforeRead: number) => {
    const at = Date.now() - 20_000, r = render(<ListReadAt.Provider value={() => at}><MarkPx it={item(100_000_000n) as never} /></ListReadAt.Provider>);
    act(() => { setConnected(true); beat(); applyFeedEvent({ kind: "marks", asOf: 0, marks: [{ market: M.toBase58(), markE6: "80000000", ageMs: 20_000 + movedBeforeRead }] }); });
    return r.container.textContent;
  };
  it.each([500, 2_000, 5_000])("a mark that moved %i ms before the read was asked for is drawn: the RPC (or an answer shared by two reads) can be that far behind", (ms) => expect(shown(ms)).toBe("$80.00"));
  it("one from well before the read is not", () => expect(shown(20_000)).toBe("$100.00"));
  it("the time of a list is when its read started, less the file's age for a visitor", async () => {
    h.read = async () => { await new Promise((ok) => setTimeout(ok, 12_000)); return [item(1n)]; };
    const t0 = Date.now(), w = list(A, false), v = list(null, false); await wait(12_500);
    expect([w.result.current.readAt!(), v.result.current.readAt!()]).toEqual([t0, t0 - FILE]);
  });
});

describe("a visitor's numbers and the strip", () => {
  it.each([[true, 0], [true, 8_000], [false, 0], [false, 8_000]])("nothing is reported while the reads work (ticket %s, reads of %i ms), 20 min live", async (ticket, ms) => {
    h.read = async () => { await new Promise((ok) => setTimeout(ok, ms)); return [item(1n)]; };
    const r = list(null, ticket); let said = 0; await liveFor(1_200_000, () => { if (r.result.current.overdue!(Date.now()) !== null) said++; }); expect(said).toBe(0);
  });
  it.each([true, false])("the reads stop working (ticket %s): it is said before the data can be older than 2 min, and the age includes the file's", async (ticket) => {
    let ok = true; h.read = async () => { if (!ok) throw new Error("429"); return [item(1n)]; };
    const r = list(null, ticket), t0 = Date.now(); await wait(1_000); ok = false; let age: number | null = null;
    while (age === null && Date.now() - t0 < 400_000) { await wait(1_000); age = r.result.current.overdue!(Date.now()); }
    expect(Date.now() - t0 + FILE).toBeLessThanOrEqual(122_000); expect(age).toBe(Date.now() - t0 + FILE);
  });
  it("the base market list says the same", async () => {
    let ok = true; const adapter = { getMarkets: async () => { if (!ok) throw new Error("429"); return [{ n: 1 }]; }, findAccount: async () => null } as never;
    const r = renderHook(() => useLeanData(adapter, {} as never, null, undefined, { list: false, account: false }), { wrapper: wrapper() }); await wait(1_000); ok = false; await wait(69_000);
    expect(r.result.current.overdue!(Date.now())).toBe(70_000 + FILE);
  });
});

describe("the feed covers a number from the time of its data", () => {
  /** the chain changes something that is not a mark (nothing pushes it) at `at`; answers are `old` ms old */
  const chain = (old: number) => { const c = { at: Infinity, reads: 0, read: async () => { c.reads++; return { fresh: Date.now() - old >= c.at }; } }; return c; };
  it("a change just before the feed was live, read from a file from before it: not kept for five minutes", async () => {
    const c = chain(FILE - 1_000); c.at = Date.now() - 1_000; act(() => { setConnected(true); beat(); });
    const r = use(c.read, { oldMs: 30_000, maySlow: true, ticket: false, dataAgeMs: FILE }); await liveFor(95_000); expect(r.result.current.data.fresh).toBe(true);
    const n = c.reads; await liveFor(200_000); expect(c.reads).toBe(n); // and then it is stretched
  });
  it("a change the feed missed, just before its reset: the files from before the reset are not trusted either", async () => {
    const c = chain(FILE - 1_000), r = use(c.read, { oldMs: 30_000, maySlow: true, ticket: false, dataAgeMs: FILE }); await liveFor(120_000);
    c.at = Date.now() - 500; act(() => { applyFeedEvent({ kind: "reset" }); r.result.current.kick(); }); await liveFor(95_000); expect(r.result.current.data.fresh).toBe(true);
  });
  it("a reset does not call a number old while the read that replaces it runs", async () => {
    h.read = async () => { await new Promise((ok) => setTimeout(ok, 3_000)); return [item(1n)]; };
    const r = list(A, false); await liveFor(250_000); act(() => applyFeedEvent({ kind: "reset" })); let said = 0; await liveFor(30_000, () => { if (r.result.current.overdue!(Date.now()) !== null) said++; }); expect(said).toBe(0);
  });
  it("a wallet's stretched list still costs one read per five minutes", async () => {
    let n = 0; h.read = async () => { n++; return [item(1n)]; }; list(A, false); await liveFor(60_000); const was = n; await liveFor(900_000); expect(n - was).toBeLessThanOrEqual(3);
  });
});

describe("the chart after a pause of the stream", () => {
  const drawn = async (owner: unknown, dataAge: number) => {
    h.wallet = owner; const a = Keypair.generate().publicKey, at = Date.now() - dataAge, it0 = { address: a, asset: "MEME", mint: Keypair.generate().publicKey.toBase58(), unitExp: 0, markPrice: 100_000_000n } as never;
    render(<ListReadAt.Provider value={() => at}><LeanChart it={it0} /></ListReadAt.Provider>); act(() => h.live({ status: "live", price: 119 })); await wait(50); act(() => h.live({ status: "stale", price: 119 })); await wait(50);
    return getSnapshot(a.toBase58()).priceUsd;
  };
  it("a visitor does not wait for the next read: 30 s after a read the mark is drawn at once", async () => expect(await drawn(null, FILE + 30_000)).toBe(100));
  it("but not from a list read over a minute ago", async () => expect(await drawn(null, FILE + 61_000)).toBe(119));
  it("a wallet's list has no such allowance", async () => { expect(await drawn(A, 59_000)).toBe(100); expect(await drawn(A, 61_000)).toBe(119); });
});

it("a file that took long to arrive is reused for ROLL_MS from when it was ASKED for, so its age keeps its bound", async () => {
  const params = ["K"]; let files = 0; setVisitorReads(true);
  vi.stubGlobal("fetch", vi.fn(async () => { files++; const at = Date.now(); await new Promise((ok) => setTimeout(ok, 3_500)); return new Response(JSON.stringify({ v: 1, at, entries: { [rpcKey("getAccountInfo", params)]: "x" } }), { headers: { date: new Date(at).toUTCString() } }); }));
  const f = pageSnapshotFetch((async () => new Response("{}")) as never), ask = () => f("rpc", { method: "POST", body: JSON.stringify({ id: 1, method: "getAccountInfo", params }) });
  const a = ask(); await wait(3_600); await a; await wait(ROLL_MS - 3_600 + 100); const b = ask(); await wait(3_600); await b; expect(files).toBe(2);
});
