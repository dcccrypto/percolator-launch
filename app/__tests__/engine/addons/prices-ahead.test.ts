/** The line to the price servers is opened by the first script (components/lean/app/trade/prices-ahead.ts): earlier, and nothing else different */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { AWAY_MS, Lane, QUIET_MS, type Socket } from "@/lib/engine/addons/seat/servers";

const URLS = ["wss://a.test/", "wss://b.test/", "wss://c.test/"];
class Fake implements Socket {
  static all: Fake[] = []; sent: string[] = []; readyState = 1; onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror: ((e: unknown) => void) | null = null;
  constructor(public url = "") { Fake.all.push(this); } send(s: string) { this.sent.push(s); } close() {}
  ready(pool: string, price: string) { this.onmessage!({ data: JSON.stringify({ t: "ready", pool, slot: "1", price, capUsd: "1", minUsd: "1" }) }); }
}
beforeEach(() => { Fake.all = []; });

describe("asked for by the first script", () => {
  const market = Keypair.generate().publicKey.toBase58(), pool = Keypair.generate().publicKey;
  const page = async (path: string, head: unknown, env = URLS.join(",")) => {
    vi.resetModules(); vi.useFakeTimers(); vi.stubGlobal("WebSocket", Fake); vi.stubEnv("NEXT_PUBLIC_LEAN_ORDER_SERVERS", env);
    window.history.replaceState(null, "", path); (window as unknown as Record<string, unknown>).__LEAN_BOOT__ = head === undefined ? undefined : { head: Promise.resolve(head) };
    const m = await import("@/components/lean/app/trade/prices-ahead"), s = await import("@/lib/engine/addons/seat/servers"); await m.pricesAhead(); return { lane: s.laneFor(URLS), HANDED: m.HANDED_OVER_MS };
  };
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

  it("the page's own line has the price when the page begins to look, still only by two servers", async () => {
    const { lane } = await page(`/trade/${market}`, { v: 1, at: 1, head: { k: market, n: "X", p: "$1", r: pool.toBase58() } });
    expect(Fake.all.map((s) => s.url)).toEqual(URLS);
    Fake.all.forEach((s) => s.onopen!()); expect(Fake.all[0]!.sent.map((x) => JSON.parse(x))).toContainEqual({ t: "hello", pool: pool.toBase58() });
    Fake.all[0]!.ready(pool.toBase58(), "1000000"); expect(lane.live(pool).state).not.toBe("live"); expect(lane.state(pool).prices).toEqual([]);
    Fake.all[1]!.ready(pool.toBase58(), "1000000"); expect(lane.live(pool)).toEqual({ px: 1_000_000n, state: "live" });
    lane.open({ pool, seat: pool, portfolio: null }); expect(Fake.all).toHaveLength(3); expect(lane.state(pool).prices).toHaveLength(2);
  });
  it("nobody who came: the line is let go", async () => {
    const { HANDED } = await page(`/trade/${market}`, { v: 1, at: 1, head: { k: market, n: "X", p: "$1", r: pool.toBase58() } });
    const shut = vi.spyOn(Fake.all[0]!, "close"); await vi.advanceTimersByTimeAsync(HANDED + 10); expect(shut).toHaveBeenCalled();
  });
  it("handed over: the page that looks keeps its sockets when the script lets go", async () => {
    const { lane, HANDED } = await page(`/trade/${market}`, { v: 1, at: 1, head: { k: market, n: "X", p: "$1", r: pool.toBase58() } });
    lane.watch(pool); const shut = vi.spyOn(Fake.all[0]!, "close"); await vi.advanceTimersByTimeAsync(HANDED + 10); expect(shut).not.toHaveBeenCalled(); expect(Fake.all).toHaveLength(3);
  });
  it("the page takes its servers from a source of its own: nothing is opened ahead", async () => {
    const list = JSON.stringify({ orderServers: URLS }), head = { v: 1, at: 1, head: { k: market, n: "X", p: "$1", r: pool.toBase58() } };
    vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", list); await page(`/trade/${market}`, head, ""); expect(Fake.all).toHaveLength(3);
    Fake.all = []; vi.stubEnv("NEXT_PUBLIC_LEAN_ADDONS", list); await page(`/trade/${market}`, head, ""); expect(Fake.all).toHaveLength(0);
  });
  it.each([["no file", undefined], ["the file did not come", null], ["a market that takes no orders there", { v: 1, at: 1, head: { k: market, n: "X", p: "" } }], ["another market's file", { v: 1, at: 1, head: { k: "other", n: "X", p: "", r: pool.toBase58() } }], ["no address in it", { v: 1, at: 1, head: { k: market, n: "X", p: "", r: "nonsense" } }]])("%s: nothing is opened", async (_n, head) => {
    await page(`/trade/${market}`, head); expect(Fake.all).toHaveLength(0);
  });
});

describe("waiting on a line that was opened ahead", () => {
  const start = () => { const c = { now: 100_000 }, lane = new Lane(URLS, (u) => new Fake(u), () => c.now), pool = Keypair.generate().publicKey; lane.watch(pool, true); return { c, lane, pool }; };
  it("the page waits its own full time before it says stopped or away", () => {
    const { c, lane, pool } = start(); c.now += 10_000;
    lane.watch(pool); lane.open({ pool, seat: pool, portfolio: null });
    expect([lane.live(pool).state, lane.state(pool).away]).toEqual(["wait", false]);
    c.now += AWAY_MS; expect(lane.state(pool).away).toBe(true); c.now += QUIET_MS; expect(lane.live(pool).state).toBe("stopped");
  });
  it("read while the page is drawn, before it says that it looks: it waits, no word of stopped or away for one frame", () => {
    const { c, lane, pool } = start(); c.now += 10_000; expect([lane.live(pool).state, lane.state(pool).away]).toEqual(["wait", false]);
    lane.watch(pool); c.now += AWAY_MS + QUIET_MS; expect([lane.live(pool).state, lane.state(pool).away]).toEqual(["stopped", true]);
  });
  it("servers that refused the script are asked again at once when the page looks, and not only when their pause is over", () => {
    vi.useFakeTimers(); try {
      const { lane, pool } = start(); Fake.all.forEach((s) => s.onclose!()); expect(Fake.all).toHaveLength(3); const done = lane.watch(pool); expect(Fake.all).toHaveLength(6);
      vi.advanceTimersByTime(400); expect(Fake.all).toHaveLength(6); done();
    } finally { vi.useRealTimers(); }
  });
  it("only the first who looks moves that time: with sockets that hang, going from market to market or connecting a wallet does not put it off", () => {
    const { c, lane, pool } = start(); c.now += 10_000; let shut = lane.watch(pool);
    for (let i = 0; i < 5; i++) { c.now += AWAY_MS / 5; const next = Keypair.generate().publicKey, s = [lane.watch(next), lane.open({ pool: next, seat: next, portfolio: null })]; shut(); shut = () => s.forEach((f) => f()); }
    expect(lane.state(pool).away).toBe(true);
  });
  it("one server has answered and two hang: they are away as soon as the page looks", () => {
    const { c, lane, pool } = start(); Fake.all[0]!.onopen!(); Fake.all[0]!.ready(pool.toBase58(), "5"); c.now += AWAY_MS;
    lane.open({ pool, seat: pool, portfolio: null }); expect(lane.state(pool)).toMatchObject({ away: true, prices: [] });
  });
  it("the page file named another pool: the page's own has no price until two servers name that one", () => {
    const { lane, pool: other } = start(), pool = Keypair.generate().publicKey; Fake.all.forEach((s) => { s.onopen!(); s.ready(other.toBase58(), "7"); });
    lane.watch(pool); lane.open({ pool, seat: pool, portfolio: null }); expect(lane.state(pool).prices).toEqual([]); expect(lane.live(pool).px).toBeNull();
    Fake.all[0]!.ready(pool.toBase58(), "9"); expect(lane.state(pool).prices).toEqual([]); Fake.all[1]!.ready(pool.toBase58(), "9"); expect(lane.state(pool).prices).toEqual([9n, 9n]);
  });
  it("a line that nobody opened ahead waits as it always did", () => {
    const c = { now: 100_000 }, lane = new Lane(URLS, (u) => new Fake(u), () => c.now), pool = Keypair.generate().publicKey; lane.watch(pool); c.now += AWAY_MS;
    lane.open({ pool, seat: pool, portfolio: null }); expect(lane.state(pool).away).toBe(true);
  });
  it("servers that refused are away at once, however often somebody begins to look", () => {
    vi.useFakeTimers(); try {
      const { c, lane, pool } = start(); Fake.all.forEach((s) => s.onclose!()); c.now += 10_000;
      for (let i = 0; i < 3; i++) { const shut = lane.open({ pool, seat: pool, portfolio: null }); expect(lane.state(pool).away).toBe(true); shut(); }
    } finally { vi.useRealTimers(); }
  });
});
