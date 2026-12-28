/** Leverage on a seat: the largest order and the order for a chosen leverage, checked against a hand calculation of the program's margin test (money left after fee and spread >= margin at the mark). */
import { describe, it, expect } from "vitest";
import { maxOrderQty, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { HEADROOM_BPS, largestOpen, leverRange, opening, qtyForLever, roomLeft, tenths, whyNoMore, type Lever } from "@/lib/engine/addons/seat/leverage";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, P = 100n * U, F = fixtureLimits;
/** 5x: 20 % to open, spread 0.20 %, pool $10,000 */
const five: LimitsInput = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n, minMm: U } };
const lever = (o: Partial<Lever> = {}): Lever => ({ limits: five, mark: P, base: P, capUsd: null, held: 0n, buys: true, money: 100n * U, feeBps: 10n, ...o });
/** the program's test, by hand: fee on the fill, the fill's distance from the mark, then the whole position's margin at the mark */
const carries = (l: Lever, q: bigint, px: bigint) => {
  const fee = (q * px * l.feeBps) / (U * 10_000n), loss = (q * (l.buys ? px - l.mark : l.mark - px)) / U;
  return l.money - fee - loss >= (((l.held + q) * l.mark) / U) * 2_000n / 10_000n;
};

describe("the largest order", () => {
  it("5x on $100: about 4.90 units, less than the figure that forgets what the order costs, which the program would refuse", () => {
    const q = largestOpen(lever()), px = (P * 10_020n) / 10_000n;
    expect(q).toBeGreaterThan(4_901_000n); expect(q).toBeLessThan(4_903_000n); expect(carries(lever(), q, px)).toBe(true);
    const old = maxOrderQty(five, { buys: true, equity: 100n * U });
    expect(old).toBe(5n * U); expect(carries(lever(), old, px)).toBe(false);
    expect(tenths(opening(lever(), q)!.levX100)).toBe(5);
  });
  it("both sides, small and large money, held or not, servers' price off the mark: always carried by hand, and next to nothing is left on the table", () => {
    for (const buys of [true, false]) for (const money of [3n, 100n, 999n, 1_500n]) for (const held of [0n, U / 10n]) for (const off of [0n, 30n]) {
      const base = buys ? (P * (10_000n + off)) / 10_000n : (P * (10_000n - off)) / 10_000n, l = lever({ buys, money: money * U, held, base }), q = largestOpen(l);
      const px = buys ? (base * 10_020n + 9_999n) / 10_000n : (base * 9_980n) / 10_000n;
      if (q === 0n) continue;
      const why = `${buys} ${money} ${held} ${off} ${q}`;
      expect(carries(l, q, px), why).toBe(true);
      expect(opening(l, q + q / 500n + 2n), why).toBeNull(); // the headroom (0.5 %) is all that is kept back
    }
    expect(HEADROOM_BPS).toBe(50n);
  });
  it("no money, no market price: nothing", () => { expect(largestOpen(lever({ money: 0n }))).toBe(0n); expect(largestOpen(lever({ base: 0n }))).toBe(0n); expect(largestOpen(lever({ money: U / 100n }))).toBe(0n); });
});

describe("the order for a chosen leverage", () => {
  it("reads back as that leverage from 1x to the most, and grows with it", () => {
    for (const buys of [true, false]) {
      const l = lever({ buys, money: 250n * U }), r = leverRange(l);
      expect([r.min, r.max]).toEqual([1, 5]);
      let last = 0n;
      for (const x of [1, 1.5, 2, 3.3, 4, 4.9]) { const q = qtyForLever(l, x, r.most), at = opening(l, q)!; expect(tenths(at.levX100), `${buys} ${x}`).toBe(x); expect(q).toBeGreaterThan(last); last = q; }
      expect(qtyForLever(l, 50, r.most)).toBe(r.most);
    }
  });
  it("adding to a position: the whole position counts, and the slider starts where it already is", () => {
    const l = lever({ held: 2n * U }), r = leverRange(l); // $200 held on $100
    expect(r.min).toBe(2); const q = qtyForLever(l, 3, r.most); expect(tenths(opening(l, q)!.levX100)).toBe(3); expect(q).toBeGreaterThan(900_000n); expect(q).toBeLessThan(1_000_000n);
  });
  it("a market too thin for 1x says so: the most is below the least", () => {
    const l = lever({ money: 100_000n * U }), r = leverRange(l); expect(r.most).toBeGreaterThan(0n); expect(r.max).toBeLessThan(r.min);
    expect(whyNoMore(l, r.most)).toMatch(/only take about \$[\d,]+ more on this side/);
  });
});

describe("why there is no more", () => {
  const why = (limits: LimitsInput, o: Partial<Lever> = {}) => { const l = lever({ limits, ...o }); return whyNoMore(l, largestOpen(l)); };
  it("the market's own cap, the rising limit, the next step's liquidity, a crowded side, too little money", () => {
    expect(why(five)).toBe("5x is the most this market allows.");
    const rising = { ...five, cfg: { ...five.cfg, ceilX100: 300n } };
    expect(why(rising)).toBe("The limit is 3x now. It rises 1x at a time as people trade, up to 5x.");
    const young = { ...five, cfg: { ...five.cfg, lLaunch: 200n, lev: [300n, 500n, 1_000n] }, lpEquity: 1_000n * U };
    expect(why(young)).toBe("The limit is 2x. 3x needs about $5,000 in this market's vault; it has $1,000.");
    const oi = 60n * U, crowded = { ...five, lpSigned: -oi, market: { ...five.market, oiLong: oi, oiShort: oi }, cfg: { ...five.cfg, rcLong: oi } };
    expect(why(crowded, { money: 500n * U })).toMatch(/side is large for the vault, so a larger position needs more of your money/);
    expect(why(five, { money: U / 100n })).toBe("This is too little money for any position here. Add more.");
  });
});

describe("little room is not a leverage limit", () => {
  it("the pool's room or Core's own holds the order back: how much is left, in dollars; else null", () => {
    expect(roomLeft(lever(), largestOpen(lever()))).toBeNull(); // the money
    const tight = lever({ room: 800_000n }), most = largestOpen(tight); // Core lets this side grow by 0.8 units at $100
    expect(most).toBeLessThanOrEqual(800_000n); expect(roomLeft(tight, most)).toBe(80n * U); expect(whyNoMore(tight, most)).toBe("This market can only take about $80 more on this side right now. Its limit for each side was fixed at launch, so there is more room only when others close.");
    expect(whyNoMore(lever({ room: 0n }), 0n)).toBe("This side of the market is full right now. More room opens only when others close.");
    const rich = lever({ money: 1_000_000n * U }), top = largestOpen(rich), left = roomLeft(rich, top)!; // more money than the pool can take
    expect(left).toBeGreaterThan(0n); expect((top * P) / U).toBeLessThanOrEqual(left); expect(whyNoMore(rich, top)).toContain(`$${(left / U).toLocaleString("en-US")} more on this side`);
  });
});
