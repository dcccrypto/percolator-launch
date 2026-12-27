/** Council D of 27 Dec, 1, 2 and 6, without the programs: the room under the signed limit against the program's own rule written out (PoolOrders `capGate`), the margin rate, and what is gone from an account
 *  when the answer to a pay-out got lost. The same on the REAL programs: packd-1227.it */
import { describe, expect, it } from "vitest";
import { capLeft, limitsView, poolMost, previewOrder, sideMost, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { moneyToFill, opening, partOpening, whyNoMore, type Lever } from "@/lib/engine/addons/seat/leverage";
import { wentOut } from "@/lib/engine/addons/seat/payout";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";
const U = 1_000_000n, max = (a: bigint, b: bigint) => (a > b ? a : b), rnd = (seed: number) => { let x = (seed * 2654435761) >>> 0 || 1; return (n: number) => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return BigInt(Math.floor((x / 4294967296) * n)); }; };
/** traders hold `long` and `short`, the pool the difference; so both sides of the open interest are one number */
const market = (long: bigint, short: bigint, mark: bigint, capUsd?: bigint, equity = 10_000n * U): LimitsInput => ({ ...F, capUsd, lpEquity: equity, lpSigned: short - long, cfg: { ...F.cfg, rcLong: long, rcShort: short }, market: { ...F.market, markPrice: mark, oiLong: max(long, short), oiShort: max(long, short), rawBasisLong: max(long, short), rawBasisShort: max(long, short) } });

describe("the room under the signed limit", () => {
  it("is to the contract what the program takes: both sides whole after the fill, rounded up, 4,000 markets by dice", () => {
    for (let seed = 1; seed <= 4_000; seed++) {
      const r = rnd(seed), mark = 50n * U + r(100_000_000), cap = (100n + r(900)) * U, units = (cap * U) / mark, long = (units * r(1_300)) / 1_000n, short = (units * r(1_300)) / 1_000n, buys = seed % 2 === 0;
      const turns = seed % 3 === 0 ? ((buys ? short : long) * r(1_001)) / 1_000n : 0n, left = capLeft(market(long, short, mark, cap), buys, turns)!;
      /** what the program sees after an order that closes `turns` on the other side and opens `x` here */
      const takes = (x: bigint) => { const l = buys ? long + x : long - turns, s = buys ? short - turns : short + x; return ((max(l, s) * mark + U - 1n) / U) <= cap; };
      expect(takes(left + 1n), `seed ${seed}: one more than ${left}`).toBe(false); if (left > 0n) expect(takes(left), `seed ${seed}: ${left}`).toBe(true);
    }
  });
  it("the other side alone is over the limit (a liquidation has cut this one): nothing opens, the program asks both", () => {
    const i = market(4n * U, 4n * U, 100n * U, 1_000n * U), cut = { ...i, market: { ...i.market, oiShort: 11n * U } }; expect([capLeft(i, true), capLeft(cut, true)]).toEqual([6n * U, 0n]);
  });
  it("no limit, no word of it", () => { expect(capLeft(market(5n * U, 0n, 100n * U), true)).toBeNull(); });
  it("the pool holds $207 of a side that may hold $200: neither side takes anything, however small, and the reason is the token's limit, not the vault", () => {
    const i = market(1_900_000n, 0n, 109n * U, 200n * U), v = limitsView(i); expect([v.roomBuy, v.roomSell]).toEqual([0n, 0n]); expect(previewOrder(i, { buys: false, qty: 1n, equity: 10n ** 30n })).toMatchObject({ ok: false, code: 1024 });
    const l: Lever = { limits: i, mark: 109n * U, base: 109n * U, capUsd: 200n * U, held: 0n, buys: false, money: 1_000n * U, feeBps: 10n }; expect(whyNoMore(l, 0n)).toMatch(/The limit follows the token's own pools/);
  });
});
describe("the margin rate on a side that is nearly full for the token's limit", () => {
  const cap = 900n * U, i = market(8n * U, 0n, 100n * U, cap, 20_000n * U);
  it("counts from the pool's own room, the crowd fee from the smaller of the two (RiskController `pfgReq`, PoolOrders `fastPx`)", () => {
    expect(sideMost(i)).toBe(9n * U); expect(poolMost(i)).toBe(200n * U); const o = { buys: true, qty: U, equity: 10n ** 30n }, near = previewOrder(i, o), free = previewOrder({ ...i, capUsd: undefined }, o);
    if (!near.ok || !free.ok) throw new Error("both take it"); expect(near.imrBps).toBe(free.imrBps); expect(near.execPrice).toBeGreaterThan(free.execPrice);
  });
  it("the least money that fills the side: enough by itself where nothing is held, and more where a position needs it too", () => {
    const at = (behind: bigint, held: bigint) => { const bet = { limits: i, mark: 100n * U, base: 100n * U, capUsd: cap, held, buys: true, feeBps: 10n }, whole = (m: bigint): Lever => ({ ...bet, money: behind + m }), m = moneyToFill(whole, 990_000n, 800n * U)!; return { m, takes: !!partOpening(whole(m), m, 980_100n), less: !!opening(whole(m - 20_000n), 980_100n) }; };
    const fresh = at(0n, 0n), rich = at(800n * U, 8n * U), poor = at(330n * U, 8n * U); expect(fresh.takes && rich.takes && poor.takes).toBe(true); expect(rich.m).toBe(fresh.m); expect(fresh.m).toBeLessThan(110n * U); expect(poor.m).toBeGreaterThan(fresh.m); expect(poor.less).toBe(false);
  });
});
describe("a pay-out whose answer got lost", () => {
  const at = (equity: number, held = 75, mark = 100) => ({ equity: BigInt(equity) * U, held: BigInt(held) * U, mark: BigInt(mark) * U }), one = [{ amount: 1_250n * U, book: at(5_000) }];
  it("the account says whether it went out, whatever the price did in between", () => {
    expect(wentOut(one, at(3_750, 56))).toBe(1_250n * U); expect(wentOut(one, at(5_000, 56))).toBe(0n);
    // 75 long, the price 20 lower and then a part closed: $1,500 are lost by all of the 75; 75 short: won
    expect(wentOut(one, at(3_500, 56, 80))).toBe(0n); expect(wentOut(one, at(2_250, 56, 80))).toBe(1_250n * U); const short = [{ amount: 1_250n * U, book: at(5_000, -75) }]; expect(wentOut(short, at(5_250, -56, 80))).toBe(1_250n * U); expect(wentOut(short, at(6_500, -56, 80))).toBe(0n);
    // a small pay-out beside a move that costs more than it: half of 100 short was closed after the move
    const thin = [{ amount: 17n * U, book: at(243, -100, 107) }]; expect(wentOut(thin, at(243 - 300, -50, 110))).toBe(0n); expect(wentOut(thin, at(243 - 300 - 17, -50, 110))).toBe(17n * U);
    // all of it is closed by now
    expect(wentOut(one, at(3_500, 0, 80))).toBe(0n); expect(wentOut(one, at(2_250, 0, 80))).toBe(1_250n * U);
  });
  it("a close costs up to 3 %: the part that this page has closed counts at the price it was filled at, so a pay-out smaller than that cost is not taken for gone", () => {
    const book = { ...at(2_000, 100), filled: { qty: 7n * U, value: 700n * U * U } }, sold = (qty: number, px: bigint) => ({ qty: 7n * U + BigInt(qty) * U, value: 700n * U * U + BigInt(qty) * U * px }), small = [{ amount: 200n * U, book }], now = { equity: 1_775n * U, held: 50n * U, mark: 99n * U, filled: sold(50, 96_500_000n) };
    expect(wentOut(small, now)).toBe(0n); expect(wentOut(small, { ...now, equity: 1_575n * U })).toBe(200n * U);
    const short = [{ amount: 200n * U, book: { ...at(2_000, -100) } }], bought = { equity: 1_775n * U, held: -50n * U, mark: 101n * U, filled: { qty: -50n * U, value: -50n * U * 103_500_000n } }; expect(wentOut(short, bought)).toBe(0n); expect(wentOut(short, { ...bought, equity: 1_575n * U })).toBe(200n * U);
  });
  it("two of them: each is told apart", () => {
    const first = { amount: 1_250n * U, book: at(5_000) }; expect(wentOut([first, { amount: 937n * U, book: at(3_750, 56) }], at(2_813, 42))).toBe(2_187n * U); expect(wentOut([first, { amount: 937n * U, book: at(3_750, 56) }], at(3_750, 42))).toBe(1_250n * U);
    expect(wentOut([first, { amount: 1_250n * U, book: at(5_000, 56) }], at(3_750, 42))).toBe(1_250n * U); expect(wentOut([first, { amount: 1_250n * U, book: at(5_000, 56) }], at(5_000, 42))).toBe(0n);
  });
});
