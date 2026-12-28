import { describe, expect, it } from "vitest";
import { behind, againstTraders, holdersOf, moneyInOut, onMove, paidIn, poolResult, poolWorth, EVENTS_ASKED, type PoolFill } from "@/lib/engine/addons/views/pool-book";
import { FILLS_LIMIT } from "@/lib/engine/entry";

const NONE = { long: 0n, short: 0n }, M = "market", u = 1_000_000n; // one unit, one dollar
const fill = (trader: string, side: "long" | "short", size: bigint, price: number, sec: number): PoolFill => ({ slab_address: M, trader, side, size: String(size), price, leg_index: 0, created_at: new Date(sec * 1000).toISOString() });

describe("onMove: what a price move does to the pool", () => {
  it("a pool that is short loses when the price rises and wins when it falls", () => {
    // the pool holds 100 units short at $1.40: +10 % costs it $14
    expect(onMove(-100n * u, 1_400_000n, 10n)).toBe(-14n * u);
    expect(onMove(-100n * u, 1_400_000n, -10n)).toBe(14n * u);
    expect(onMove(100n * u, 1_400_000n, 10n)).toBe(14n * u);
  });
  it("nothing when longs and shorts are even", () => { expect(onMove(0n, 1_400_000n, 10n)).toBe(0n); });
});

describe("moneyInOut and the result", () => {
  const e = (kind: string, subject: string, amount: string) => ({ kind, subject, amount });
  it("adds the deposits and withdrawals of the liquidity account only", () => {
    const io = moneyInOut([e("collateral_deposit", "lp", "1000000000"), e("collateral_withdraw", "lp", "200000000"), e("collateral_deposit", "other", "999"), e("fill", "lp", "5")], "lp");
    expect(io).toEqual({ put: 1_000_000_000n, taken: 200_000_000n });
    // $1000 in, $200 out, $810 there now: $10 made
    expect(poolResult(810_000_000n, io!)).toBe(10_000_000n);
  });
  it("says nothing when the record cannot be whole", () => {
    expect(moneyInOut(undefined, "lp")).toBeNull();
    expect(moneyInOut([], "lp")).toBeNull(); // every market starts with a deposit
    expect(moneyInOut([e("collateral_withdraw", "lp", "1")], "lp")).toBeNull();
    expect(moneyInOut(Array.from({ length: EVENTS_ASKED }, () => e("collateral_deposit", "lp", "1")), "lp")).toBeNull();
    expect(moneyInOut([e("collateral_deposit", "lp", "not a number")], "lp")).toBeNull();
  });
  it("the pool is its balance, the margin it holds and the profit still to be paid", () => { expect(poolWorth({ capital: 5n, lockedMm: 3n, pendingPnl: 2n })).toBe(10n); });
});

describe("againstTraders: the other side of the fills", () => {
  it("is what the traders made, turned round, at each price", () => {
    const fills = [fill("a", "long", 100n * u, 1.0, 10)];
    expect(againstTraders(fills, M, [{ at: 5_000, px: 900_000n }, { at: 10_000, px: 1_000_000n }, { at: 20_000, px: 1_100_000n }], { long: 100n * u, short: 0n }))
      .toEqual({ points: [{ at: 10_000, v: 0n }, { at: 20_000, v: -10n * u }], until: null }); // nothing before the first fill
  });
  it("keeps what was realised after a close", () => {
    const fills = [fill("a", "short", 100n * u, 1.2, 20), fill("a", "long", 100n * u, 1.0, 10)]; // newest first, as the indexer answers
    expect(againstTraders(fills, M, [{ at: 30_000, px: 5_000_000n }], NONE)).toEqual({ points: [{ at: 30_000, v: -20n * u }], until: null });
  });
  it("is nothing for a cut or broken record", () => {
    expect(againstTraders(Array.from({ length: FILLS_LIMIT }, () => fill("a", "long", u, 1, 1)), M, [], { long: BigInt(FILLS_LIMIT) * u, short: 0n })).toBeNull();
    expect(againstTraders([{ ...fill("a", "long", u, 1, 1), side: null }], M, [], { long: u, short: 0n })).toBeNull();
    expect(againstTraders([], M, [{ at: 1, px: 1n }], NONE)).toEqual({ points: [], until: null });
  });
});

describe("holdersOf: who holds what against the pool", () => {
  const fills = [fill("a", "long", 50n * u, 1.0, 10), fill("b", "short", 30n * u, 1.1, 20), fill("c", "long", 10n * u, 1.0, 30), fill("c", "short", 10n * u, 1.2, 40)];
  it("lists the open positions, largest first, when they add up to the chain's two sides", () => {
    const h = holdersOf(fills, M, 1_200_000n, { long: 50n * u, short: 30n * u })!;
    expect(h.map((x) => [x.trader, x.held, x.entry, x.pnl])).toEqual([["a", 50n * u, 1_000_000n, 10n * u], ["b", -30n * u, 1_100_000n, -3n * u]]);
  });
  it("names nobody when the sums do not match the chain", () => { expect(holdersOf(fills, M, 1_200_000n, { long: 60n * u, short: 30n * u })).toBeNull(); });
});

describe("a record that is behind the chain", () => {
  const events = [{ kind: "collateral_deposit", subject: "pfl", amount: "1100000000", signature: "a" }];
  it("is behind while a withdrawal sent from here is not in it, and not after", () => {
    expect(behind(events, [])).toBe(false);
    expect(behind(events, ["a"])).toBe(false);
    expect(behind(events, ["a", "w"])).toBe(true);
    expect(behind([...events, { kind: "collateral_withdraw", subject: "pfl", amount: "1102968119", signature: "w" }], ["a", "w"])).toBe(false);
  });
});

describe("paidIn: what traders paid into the pool, spread and size cost", () => {
  const T = { spreadBps: 100n, kinkBps: 5_000n, utilMaxBps: 200n }, born = { kind: "market_created", subject: null, amount: null };
  /** a fill as the indexer keeps it: `long`, `short` = what each side holds after it, `w` 0 = it only made a position smaller */
  const f = (buys: boolean, qty: bigint, px: bigint, long: bigint, short: bigint, cap = 20n * u, w = long > short ? long : short) => ({ kind: "fill", subject: "p", amount: `${qty}`, detail: { taker_buys: buys, fill_qty: `${qty}`, exec_price_e6: `${px}`, evt_gate: { w_after: `${w}`, n_cap: `${cap}`, rc_long: `${long}`, rc_short: `${short}` } } });
  const sum = (...oldestFirst: object[]) => paidIn([born, ...oldestFirst].reverse() as never, T), other = { kind: "unresolved_fill", subject: null, amount: null, detail: {} };
  it("an opening pays, long or short; a big one its size cost too; a close pays nothing", () => {
    // 1 at $100 and 1 %: $1. Then the short side, 14 of 20 = 70 %: 1 % and 0.8 %, of $1,400
    expect(sum(f(true, u, 101n * u, u, 0n))).toBe(u); expect(sum(f(false, 14n * u, 98_200_000n, 0n, 14n * u))).toBe(25_200_000n);
    expect(sum(f(true, u, 101n * u, u, 0n), f(false, u, 100n * u, 0n, 0n, u, 0n))).toBe(u); expect(sum()).toBe(0n);
  });
  it("two real ones of devnet (25 and 26 Dec): the price that is left is the market's own at that minute", () => {
    // 59.9 % full: 1.40 %; its mark was 23.339777 to 23.339844 in those five minutes. 69.4 %: 1.78 %, mark 1.390501 to 1.391719
    for (const [qty, px, own, cap, lo, hi] of [[u, 23_666_587n, 5_141_422n, 8_579_690n, 23_339_777n, 23_339_844n], [u, 1_415_597n, 100_086_071n, 144_150_454n, 1_390_501n, 1_391_719n]] as const) { const paid = sum(f(true, own, px, own, 0n, cap))!, mark = px - (paid * qty) / own; expect(mark).toBeGreaterThanOrEqual(lo); expect(mark).toBeLessThanOrEqual(hi); }
  });
  it("an order that turns a position round pays the spread on all of it, as the program takes it", () => { expect(sum(f(true, u, 101n * u, u, 0n), f(false, 3n * u, 99n * u, 0n, 2n * u))).toBe(u + 3n * u); });
  it("a close that the record does not say in full is no hindrance while the other side stands as it was; else it is not known", () => {
    expect(sum(f(true, u, 101n * u, u, 0n), other, f(true, u, 101n * u, u, 0n))).toBe(2n * u);
    expect(sum(f(true, 2n * u, 101n * u, 2n * u, 0n), other, f(false, 2n * u, 99n * u, u, u))).toBeNull();
  });
  it("never a smaller sum: a cut record, one without its beginning, a fill that says too little", () => {
    const one = f(true, u, 101n * u, u, 0n); expect(paidIn(undefined, T)).toBeNull(); expect(paidIn([one] as never, T)).toBeNull(); expect(paidIn(Array.from({ length: EVENTS_ASKED }, () => born) as never, T)).toBeNull();
    expect(sum(one, { ...one, detail: { ...one.detail, evt_gate: null } })).toBeNull(); expect(sum({ kind: "fill", subject: "p", amount: "1" })).toBeNull();
  });
});
