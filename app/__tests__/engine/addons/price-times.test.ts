/** A price that stands still: is the market quiet, or is nobody answering? (Lane.times, for the eye only) */
import { expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";

class Fake implements Socket { readyState = 1; onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror: ((e: unknown) => void) | null = null; send() {} close() { this.readyState = 3; } }
const start = () => {
  const c = { now: 100_000 }, socks: Fake[] = [], lane = new Lane(["a", "b", "c"], () => { const s = new Fake(); socks.push(s); return s; }, () => c.now), pool = Keypair.generate().publicKey, stop = lane.watch(pool);
  socks.forEach((s) => s.onopen!());
  const say = (price: number, ageMs = 0, who = [0, 1, 2]) => who.forEach((i) => socks[i]!.onmessage!({ data: JSON.stringify({ t: "ready", pool: pool.toBase58(), slot: "1", price: String(price), capUsd: "1", minUsd: "1", ageMs }) }));
  return { c, lane, pool, stop, say };
};

it("knows nothing before a server has spoken", () => {
  const { lane, pool, stop } = start(); expect(lane.times(pool)).toEqual({ answered: null, priced: null, changed: null, sinceSeen: false }); stop();
});
it("a quiet pool: the answers go on, the price has been the same since the page first heard it", () => {
  const { c, lane, pool, stop, say } = start(); say(1_000_000, 500); lane.times(pool);
  for (let i = 0; i < 45; i++) { c.now += 1_000; say(1_000_000, 500); }
  expect(lane.times(pool)).toEqual({ answered: 145_000, priced: 144_500, changed: 100_000, sinceSeen: true }); expect(lane.live(pool).state).toBe("live"); stop();
});
it("a price that moved is as young as its move, and no longer 'at least'", () => {
  const { c, lane, pool, stop, say } = start(); say(1_000_000); lane.times(pool); c.now += 10_000; say(1_001_000);
  expect(lane.times(pool)).toMatchObject({ changed: 110_000, sinceSeen: false }); stop();
});
it("a dead line: the last answer grows old while the last change stays what it was, and the price is called stopped", () => {
  const { c, lane, pool, stop, say } = start(); say(1_000_000); lane.times(pool); c.now += 20_000;
  expect(lane.times(pool)).toMatchObject({ answered: 100_000, changed: 100_000 }); expect(lane.live(pool).state).toBe("stopped"); stop();
});
it("asking for the times changes nothing that an order reads", () => {
  const { lane, pool, stop, say } = start(); say(1_000_000); const was = JSON.stringify(lane.pricesNow(pool), (_k, v) => (typeof v === "bigint" ? String(v) : v)); lane.times(pool);
  expect(JSON.stringify(lane.pricesNow(pool), (_k, v) => (typeof v === "bigint" ? String(v) : v))).toBe(was); stop();
});
