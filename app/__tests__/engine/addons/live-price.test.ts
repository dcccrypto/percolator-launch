/** the price for the eye: which servers' words count, when it is called stopped, and that greetings leave room for orders */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair } from "@solana/web3.js";
import { GREET_MAX, Lane, PRICE_OLD_MS, QUIET_MS, type Socket } from "@/lib/engine/addons/seat/servers";
import { liqAway, sinceRead } from "@/hooks/lean/addons/useLivePrice";

const pk = () => Keypair.generate().publicKey;
class S { readyState = 1; sent: Record<string, string>[] = []; onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror = null; send(s: string) { this.sent.push(JSON.parse(s) as Record<string, string>); } close() {} }
const world = () => { const all: S[] = [], lane = new Lane(["a", "b", "c"], () => { const s = new S(); all.push(s); return s as unknown as Socket; }); return { all, lane, up: () => all.slice(0, 3).forEach((s) => s.onopen!()), say: (i: number, pool: { toBase58(): string }, price: string, o: object = {}) => all[i]!.onmessage!({ data: JSON.stringify({ t: "ready", pool: pool.toBase58(), slot: "9", price, capUsd: "1", minUsd: "1", ...o }) }) }; };
beforeEach(() => { vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); });

describe("the live price", () => {
  it("needs two servers and is the middle one: one that lies moves nothing", () => {
    const w = world(), p = pk(); w.lane.watch(p); expect(w.lane.live(p)).toEqual({ px: null, state: "wait" }); w.up();
    w.say(0, p, "100"); expect(w.lane.live(p).state).toBe("stopped"); w.say(1, p, "102"); expect(w.lane.live(p)).toEqual({ px: 101n, state: "live" });
    w.say(2, p, "999999"); expect(w.lane.live(p).px).toBe(101n); // the middle of the two that agree, as before it spoke
  });
  it("stops at once when two sockets go, after 4 s of silence, and when the servers say that the price itself is old", async () => {
    const w = world(), p = pk(); w.lane.watch(p); w.up(); const all = () => [0, 1, 2].forEach((i) => w.say(i, p, "100"));
    all(); await vi.advanceTimersByTimeAsync(QUIET_MS - 1); expect(w.lane.live(p).state).toBe("live"); await vi.advanceTimersByTimeAsync(1); expect(w.lane.live(p)).toEqual({ px: null, state: "stopped" });
    all(); expect(w.lane.live(p).state).toBe("live"); [0, 1, 2].forEach((i) => w.say(i, p, "100", { ageMs: PRICE_OLD_MS })); expect(w.lane.live(p).state).toBe("stopped");
    all(); w.all[0]!.onclose!(); expect(w.lane.live(p).state).toBe("live"); w.all[1]!.onclose!(); expect(w.lane.live(p).state).toBe("stopped");
  });
  it("a pool that no server names is not called stopped", async () => { const w = world(), p = pk(); w.lane.watch(p); w.up(); await vi.advanceTimersByTimeAsync(QUIET_MS + 1); expect(w.lane.live(p).state).toBe("none"); });
  it("is asked for every second; with 30 pools and a seat a server still hears at most 5 messages a second, every pool in turn, the seat every time", async () => {
    const w = world(), one = pk(); w.lane.watch(one); w.up(); const s = w.all[0]!; s.sent = []; await vi.advanceTimersByTimeAsync(5_000); expect(s.sent).toHaveLength(5);
    const pools = Array.from({ length: 30 }, pk), seat = { pool: pk(), seat: pk(), portfolio: pk() }; pools.forEach((p) => w.lane.watch(p)); w.lane.open(seat); s.sent = [];
    await vi.advanceTimersByTimeAsync(11_000); expect(s.sent.length).toBeLessThanOrEqual(11 * (GREET_MAX + 1));
    expect(s.sent.filter((x) => x.pool === seat.pool.toBase58())).toHaveLength(11); expect(new Set(s.sent.map((x) => x.pool)).size).toBe(32);
  });
  it("the same pool as the seat's is asked for once; the sockets close when nobody looks", async () => {
    const w = world(), p = pk(), a = w.lane.open({ pool: p, seat: pk(), portfolio: pk() }), b = w.lane.watch(p); w.up(); const s = w.all[0]!; s.sent = []; await vi.advanceTimersByTimeAsync(3_000);
    expect(s.sent).toHaveLength(3); expect(s.sent[0]!.seat).toBeTruthy(); a(); expect(w.lane.state(p).alive).toBe(3); b(); b(); expect(w.lane.state(p).alive).toBe(0);
  });
});
describe("what it changes in the figures", () => {
  const U = 1_000_000n, live = (px: bigint) => ({ px, state: "live" as const });
  it("a long gains and a short loses what the price moved since the account was read; a stopped price changes nothing", () => {
    const l = { side: "long" as const, size: 2n * U, notional: 200n * U }; expect(sinceRead(l, live(103n * U))).toBe(6n * U); expect(sinceRead({ ...l, side: "short" }, live(103n * U))).toBe(-6n * U); expect(sinceRead(l, { px: 103n * U, state: "stopped" })).toBe(0n); expect(sinceRead(null, live(1n))).toBe(0n);
  });
  it("distance to liquidation counts from the live price, and says when it is past", () => { expect(liqAway("long", 90n, 100n)).toBe(1000n); expect(liqAway("short", 110n, 100n)).toBe(1000n); expect(liqAway("long", 90n, 90n)).toBeNull(); expect(liqAway("short", 110n, 111n)).toBeNull(); });
});
