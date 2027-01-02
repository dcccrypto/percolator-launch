/** What the ticket says an order will fill at and cost. The first person on the test address read "Spread 1%" and paid 3% there and back: the side was crowded and nothing said so. */
import { describe, expect, it } from "vitest";
import { expectedFill, offText, priceNow, type Ask } from "@/lib/engine/addons/seat/cost";
import { sizeCostHelp } from "@/lib/engine/addons/seat/size-cost";
import { companions } from "@percolator/lean";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, P = 100n * U;
/** a user's market: pool $10,000, so a side may hold $2,000 = 20 contracts, half of that without a crowd fee; spread 1 %, crowd fee up to 2 %. `oi`: contracts others are long */
const market = (oi: bigint): LimitsInput => ({ ...fixtureLimits, cfg: { ...fixtureLimits.cfg, spreadBps: 100n, minAgeSlots: 0n, rcLong: oi }, lpSigned: -oi, market: { ...fixtureLimits.market, imBps: 2_000n, mmBps: 1_000n, oiLong: oi, oiShort: oi }, book: { loss: 0n, closeWinners: false } } as unknown as LimitsInput);
const ask = (o: Partial<Ask> = {}): Ask => ({ limits: market(0n), prices: [P, P, P], mark: P, capUsd: null, held: 0n, buys: true, qty: U, feeBps: 10n, ...o });

describe("opening", () => {
  it("an empty market: the spread and the fee, nothing else", () => {
    const e = expectedFill(ask())!; expect(e).toMatchObject({ px: 101n * U, offBps: 100n, spreadBps: 100n, crowdBps: 0n, feeBps: 10n, totalBps: 110n, opens: true }); expect(e.usd).toBe(U + 100_000n); // the fee is counted on the market's own price ($100), not on the fill's ($101)
    expect(expectedFill(ask({ buys: false }))).toMatchObject({ px: 99n * U, offBps: 100n, crowdBps: 0n, totalBps: 110n });
  });
  it("a crowded side costs more, and the ticket's parts add up to it; the other side does not", () => {
    // 15 of 20 contracts held after this order: half way from the kink to full
    const e = expectedFill(ask({ limits: market(14n * U) }))!; expect(e.crowdBps).toBeGreaterThan(0n); expect(e.crowdBps).toBeLessThanOrEqual(200n);
    expect(e.spreadBps + e.crowdBps).toBe(e.offBps); expect(e.px).toBe((P * (10_000n + e.offBps)) / 10_000n);
    expect(expectedFill(ask({ limits: market(17n * U) }))!.crowdBps).toBeGreaterThan(e.crowdBps); expect(expectedFill(ask({ limits: market(14n * U), buys: false }))!.crowdBps).toBe(0n);
  });
  it("it is the price the order's limit is made of, and the limit leaves room beyond it", () => {
    for (const oi of [0n, 5n, 12n, 16n]) for (const buys of [true, false]) { const a = ask({ limits: market(oi * U), buys }), q = quoteFor({ ...a.limits!, taker: { signed: 0n, recSigned: 0n } }, buys, U)!, e = expectedFill(a)!; expect(e.px).toBe(q.px); expect(buys ? q.limitPx > e.px : q.limitPx < e.px).toBe(true); }
  });
  it("counts from the price now, also while the market's own price or one server is behind", () => {
    const e = expectedFill(ask({ prices: [102n * U, 102n * U, 102n * U] }))!; expect(e.now).toBe(102n * U); expect(e.offBps).toBe(100n);
    // the market's price is the worse one for a seller: he fills from there, which is further from the price now than the spread
    const s = expectedFill(ask({ prices: [102n * U, 102n * U, 102n * U], buys: false }))!; expect(s.px).toBe(99n * U); expect(s.offBps).toBe(294n); expect(s.spreadBps).toBe(100n); expect(s.crowdBps).toBe(0n);
    expect(priceNow([P, 3n * P], 7n)).toBe(2n * P); expect(priceNow([P], 7n)).toBe(7n); expect(priceNow([3n * P, P, 2n * P], 7n)).toBe(2n * P);
  });
  it("no price is named for an order that would be refused, or while nothing is known", () => { expect(expectedFill(ask({ qty: 21n * U }))).toBeNull(); expect(expectedFill(ask({ limits: null }))).toBeNull(); expect(expectedFill(ask({ qty: 0n }))).toBeNull(); });
});

describe("closing", () => {
  it("fills at the price itself: no spread and no crowd fee, however full the side is; and no fee", () => {
    for (const oi of [1n, 18n]) { const e = expectedFill(ask({ limits: market(oi * U), held: U, buys: false }))!; expect(e).toMatchObject({ px: P, offBps: 0n, spreadBps: 0n, crowdBps: 0n, totalBps: 0n, opens: false }); expect(offText(e, false)).toBe("the price now"); }
  });
  it("says how far off it is when the market's price has not caught up", () => {
    const e = expectedFill(ask({ held: U, buys: false, prices: [102n * U, 102n * U, 102n * U] }))!; expect(e.px).toBe(P); expect(offText(e, false)).toBe("1.96% below the price now");
    const b = expectedFill(ask({ held: -U, buys: true, prices: [98n * U, 98n * U, 98n * U] }))!; expect(offText(b, true)).toBe("2.04% above the price now");
  });
});

describe("the fee is the opening's alone: the chain charges nothing for a close", () => {
  it("closing all or part, long or short: no fee", () => {
    for (const held of [5n * U, -5n * U]) for (const qty of [U, 5n * U]) expect(expectedFill(ask({ held, buys: held < 0n, qty }))).toMatchObject({ opens: false, feeBps: 0n, offBps: 0n, totalBps: 0n, usd: 0n });
  });
  it("an order that turns a position round pays on the part that opens", () => {
    const e = expectedFill(ask({ held: -U, buys: true, qty: 4n * U }))!; expect(e.opens).toBe(true); expect(e.feeBps).toBe(8n); // 10 bps on 3 of 4, in whole ones
    // the money is the program's own sum: 4 contracts $1 above the price, and 10 bps of 3 at the market's own $100 (Core: computeMarginReq qty markP tradeFeeBps)
    expect(e.usd).toBe(4n * U + 300_000n); expect(e.totalBps).toBe(107n);
  });
});

describe("size cost: the share it names is the one the price is made of", () => {
  const { utilFee } = companions.riskController, cap = 20n * U, cfg = fixtureLimits.cfg;
  it("for any order that opens, the program's own rate at that share is the cost shown", () => {
    for (const oi of [0n, 4n, 9n, 14n]) for (const qty of [1n, 3n, 6n]) for (const buys of [true, false]) {
      const e = expectedFill(ask({ limits: market(oi * U), buys, qty: qty * U }))!, users = buys ? oi : 0n;
      expect(e.use).toEqual({ bps: ((users + qty) * 10_000n) / 20n, alone: users === 0n }); expect(e.crowdBps).toBe(utilFee((users + qty) * U, cap, cfg.kinkBps, cfg.utilMaxBps));
    }
  });
  it("of an order that turns a position round, the part that opens; a close has none", () => {
    expect(expectedFill(ask({ held: -U, buys: true, qty: 4n * U }))!.use!.bps).toBe(1_500n); expect(expectedFill(ask({ held: U, buys: false }))!.use).toBeNull();
  });
  it("the words", () => {
    const terms = { kinkBps: 5_000n, utilMaxBps: 200n }, say = (bps: bigint, alone = true, side: "long" | "short" = "long") => sizeCostHelp({ terms, side, use: { bps, alone } });
    expect(say(7_000n)).toBe("Your order takes 70% of the room for longs. Above half, bigger orders cost more, up to 2%. A smaller order costs less.");
    expect(say(7_000n, false, "short")).toBe("Your order and the shorts open now take 70% of the room for shorts. Above half, bigger orders cost more, up to 2%. A smaller order costs less.");
    // at half and below nothing is charged: a smaller order would not cost less
    expect(say(5_000n)).toBe("Your order takes 50% of the room for longs. Above half, bigger orders cost more, up to 2%."); expect(say(5_001n)).toMatch(/takes 51%.*A smaller order costs less\.$/); expect(say(40n)).toMatch(/takes less than 1% of/);
    expect(sizeCostHelp({ terms: { kinkBps: 6_000n, utilMaxBps: 150n }, side: "short" })).toBe("Above 60% of the room for shorts, bigger orders cost more, up to 1.5%. A smaller order costs less.");
    // not known: no number is made up; a market without it says so
    expect(sizeCostHelp()).not.toMatch(/\d/); expect(sizeCostHelp({ terms: { kinkBps: 5_000n, utilMaxBps: 0n } })).toBe("This market charges nothing extra for a big order.");
  });
});
