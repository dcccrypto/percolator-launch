/** What a token market says about its price and its room, checked against the program's rules (FeedCheck, FeedRelay stepBps) and at their edges. */
import { describe, it, expect } from "vitest";
import { Keypair } from "@solana/web3.js";
import { FEED_AGE, capLine, capRoom, markAfterUpdate, priceAgeText, tokenPrice, type MarkNow } from "@/lib/engine/addons/views/user-price";
import { FEED_SIZE } from "@/lib/feeds/client";

const U = 1_000_000n, NOW = 10_000n, prog = Keypair.generate().publicKey;
const feed = (o: { price?: bigint; slot?: bigint; lim?: bigint; cap?: bigint; paused?: boolean } = {}) => {
  const b = Buffer.alloc(FEED_SIZE); b.write("PFR2", 0, "ascii"); b.write("PFDA", 32, "ascii"); b[37] = o.paused ? 1 : 0;
  b.writeBigUInt64LE(o.price ?? U, 8); b.writeBigUInt64LE(o.slot ?? NOW, 24); b.writeBigUInt64LE(o.lim ?? o.price ?? U, 512); b.writeBigUInt64LE(o.cap ?? 1_000n * U, 528);
  return { owner: prog, data: new Uint8Array(b) };
};
const mark = (o: Partial<MarkNow> = {}): MarkNow => ({ markPrice: U, maxMoveBps: 100n, lastOracleSlot: NOW - 10n, oi: 0n, spreadBps: 100n, halted: false, ...o });
const check = (f: Parameters<typeof feed>[0], m: Partial<MarkNow> = {}) => tokenPrice(mark(m), feed(f), prog.toBase58(), NOW).check;

describe("why a new position is refused", () => {
  it("fresh, near, with room: taken. Each rule stops it alone, exactly from its edge on", () => {
    expect(check({})).toBeUndefined();
    expect([check({ slot: NOW - FEED_AGE }), check({ slot: NOW - FEED_AGE - 1n })]).toEqual([undefined, "old"]);
    expect([check({ paused: true }), check({}, { halted: true }), check({ price: 0n })]).toEqual(["halted", "halted", "no-price"]);
    expect([check({}, { oi: 1_000n * U }), check({}, { oi: 1_001n * U })]).toEqual([undefined, "cap"]);
  });
  it("the mark after the update in front of the order counts: one step may bring it near enough, two would be needed further out", () => {
    expect([check({ price: 1_013_000n }), check({ price: 1_013_100n })]).toEqual([undefined, "far"]); // 1 % step, then 0.3 % of the mark
    expect([check({ price: 1_003_000n }, { lastOracleSlot: NOW }), check({ price: 1_003_100n }, { lastOracleSlot: NOW })]).toEqual([undefined, "far"]); // no step within one slot
  });
  it("signed orders: 1 % around the mark as it stands, both ways, and every other rule as before", () => {
    const s = { signed: true };
    expect([1_010_000n, 1_010_001n, 990_000n, 989_999n].map((price) => check({ price }, s))).toEqual([undefined, "far", undefined, "far"]);
    expect([check({ price: 1_009_000n, slot: NOW - FEED_AGE - 1n }, s), check({ price: 1_009_000n, paused: true }, s), check({ price: 0n }, s), check({ price: 1_009_000n }, { ...s, oi: 1_001n * U })]).toEqual(["old", "halted", "no-price", "cap"]);
  });
  it("an account of another program, none, or one of the wrong size is no price", () => {
    const none = { price: 0n, ageSlots: null, check: "no-price" };
    expect(tokenPrice(mark(), { ...feed(), owner: Keypair.generate().publicKey }, prog.toBase58(), NOW)).toMatchObject(none);
    expect(tokenPrice(mark(), null, prog.toBase58(), NOW)).toMatchObject(none); expect(tokenPrice(mark(), { owner: prog, data: new Uint8Array(10) }, prog.toBase58(), NOW)).toMatchObject(none);
  });
});

describe("the mark after one update", () => {
  const at = (target: bigint, last: bigint) => markAfterUpdate({ markPrice: U, maxMoveBps: 100n, lastOracleSlot: last }, target, NOW);
  it("by at most one step, half in the next slot, nothing in the same slot, both ways; no target moves nothing", () => {
    expect([at(2n * U, NOW - 50n), at(1n, NOW - 50n), at(2n * U, NOW - 1n), at(1n, NOW - 1n), at(2n * U, NOW), at(0n, NOW - 50n), at(1_000_500n, NOW - 1n)]).toEqual([1_010_000n, 990_000n, 1_005_000n, 995_000n, U, U, 1_000_500n]);
    expect(at(2n * U, NOW + 5n)).toBe(U); // a read behind the chain's own
  });
});

describe("the room under the token's cap", () => {
  const cap = { capUsd: 1_000n * U };
  it("counts what a side holds, rounded against the user, never below zero", () => { expect([capRoom(cap, U, 400n * U), capRoom(cap, U + 1n, 1n), capRoom(cap, U, 5_000n * U)]).toEqual([600n * U, 1_000n * U - 2n, 0n]); });
  it("says it before the press: fits, too much, full", () => {
    expect(capLine(undefined, U, 0n, U)).toBeNull(); expect(capLine(cap, U, 400n * U, 600n * U)).toBeNull();
    expect(capLine(cap, U, 400n * U, 601n * U)).toMatch(/^Only \$600 of the \$1,000 limit on this side is free/); expect(capLine(cap, U, 1_000n * U, U)).toMatch(/^This side of the market is full: \$1,000/);
  });
});

it("the age in words", () => {
  const said = [null, 0n, 100n, 100_000n, 10_000_000n].map((ageSlots) => priceAgeText({ ageSlots }));
  expect(said[0]).toBe("no price yet"); expect(said[1]).toBe("just now"); expect(said[2]).toMatch(/^\d+ s ago$/); expect(said[3]).toMatch(/ (min|h) ago$/); expect(said[4]).toMatch(/ h ago$/);
});
