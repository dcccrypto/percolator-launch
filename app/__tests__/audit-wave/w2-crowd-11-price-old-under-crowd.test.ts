// @vitest-environment node
// aw2-app-crowd-1225-11: how many markets a page only shows changes nothing about how old the price of the seat's pool may be.
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";

type Fake = Socket & { deliver: (x: unknown) => void };
function setup() {
  const sockets: Fake[] = [], clock = { now: 1_000_000 };
  const make = (): Socket => {
    const s: Fake = { readyState: 1, send: () => {}, close: () => {}, onopen: null, onmessage: null, onclose: null, onerror: null, deliver: (x) => s.onmessage?.({ data: JSON.stringify(x) }) };
    sockets.push(s);
    queueMicrotask(() => s.onopen?.());
    return s;
  };
  const lane = new Lane(["ws://s1", "ws://s2", "ws://s3"], make, () => clock.now);
  const say = (pool: string, ageMs: number) => { for (const s of sockets.slice(0, 2)) s.deliver({ t: "ready", pool, price: "100000000", capUsd: "50000000000", minUsd: "1000000", ageMs, slot: "100" }); };
  const shown = () => Array.from({ length: 40 }, () => Keypair.generate().publicKey);
  return { lane, clock, say, shown };
}

describe("crowd-11: many markets on the page", () => {
  it("a 25 s old price of the seat's pool is not live, and a word on it lasts no longer than with one market", async () => {
    const { lane, clock, say, shown } = setup();
    const pool = Keypair.generate().publicKey;
    const stops = shown().map((p) => lane.watch(p));
    stops.push(lane.open({ pool, seat: Keypair.generate().publicKey, portfolio: null }));
    await Promise.resolve();
    say(pool.toBase58(), 25_000);
    expect(lane.live(pool).state).toBe("stopped");
    expect(lane.pricesNow(pool)).toEqual([]);
    say(pool.toBase58(), 1_000);
    expect(lane.pricesNow(pool)).toHaveLength(2);
    clock.now += 5_000;
    expect(lane.pricesNow(pool)).toEqual([]);
    stops.forEach((f) => f());
  });

  it("a shown pool's word lasts longer between its turns, but a price the server calls old never counts", async () => {
    const { lane, clock, say, shown } = setup();
    const pools = shown(), stops = pools.map((p) => lane.watch(p));
    await Promise.resolve();
    const k = pools[0]!.toBase58();
    say(k, 25_000);
    expect(lane.pricesNow(pools[0]!)).toEqual([]);
    say(k, 1_000);
    clock.now += 9_000;
    expect(lane.pricesNow(pools[0]!)).toHaveLength(2);
    stops.forEach((f) => f());
  });
});
