import { describe, expect, it } from "vitest";
import { STAY_BPS, freeOf, mustStay } from "@/lib/engine/addons/seat/free";
import { fixtureCfg, fixtureLimits } from "./limits-fixture";

// PoolOrders.staysCovered: size x mark x max(imBps, 1,000,000 / leverage) / 10,000 stays behind a position. Price 100, birth margin 5 %, ceiling 2x here
const U = 1_000_000n, acct = (size: bigint, o: object = {}) => ({ capital: 180n * U, lockedMargin: 20n * U, equity: 200n * U, positions: size ? [{ side: "long", size }] : [], ...o }) as never;
const rules = (o: object = {}) => ({ ...fixtureLimits, cfg: { ...fixtureCfg, ...o } });
const with1pct = (x: bigint) => (x * (10_000n + STAY_BPS)) / 10_000n;

describe("what can be taken out of a seat", () => {
  it("everything without a position, also when the pool's rules are not known; with one and no rules it is not known", () => {
    expect(freeOf(acct(0n), null)).toBe(180n * U); expect(freeOf(acct(U), null)).toBeNull();
  });
  it("with a position the margin at the leverage in force stays, and a hundredth of it more", () => {
    expect(mustStay(rules(), U)).toBe(50n * U); // $100 at 2x
    expect(freeOf(acct(U), rules())).toBe(200n * U - with1pct(50n * U));
    expect(mustStay(rules({ ceilX100: 500n }), U)).toBe(20n * U);
    expect(mustStay(rules({ ceilX100: 5000n }), U)).toBe(5n * U); // never less than Core's own margin
  });
  it("a fresh risk report lowers the leverage, one that is too old does not", () => {
    const report = { ceilX100: 1000n, repLCap: 400n, repSlot: 250n }; expect(mustStay(rules(report), U)).toBe(25n * U);
    expect(mustStay({ ...rules(report), nowSlot: 10_000_000n }, U)).toBe(10n * U);
  });
  it("never more than what is not locked, never below nothing; a loss that is not settled counts, a gain does not", () => {
    expect(freeOf(acct(U / 100n), rules())).toBe(180n * U); expect(freeOf(acct(10n * U), rules())).toBe(0n);
    expect(freeOf(acct(U, { equity: 150n * U }), rules())).toBe(150n * U - with1pct(50n * U)); expect(freeOf(acct(U, { equity: 900n * U }), rules())).toBe(200n * U - with1pct(50n * U));
  });
});
