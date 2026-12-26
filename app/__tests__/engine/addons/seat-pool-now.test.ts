/** The pool the ticket counts with, right after the wallet's own fill and while others trade. A ticket named $3.4302 with no crowd fee, and the order filled at $3.4438: the pool in it was the one from before the wallet's first buy. */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import * as live from "@/lib/engine/addons/seat/live";
import type { SeatView } from "@/lib/engine/addons/seat/read";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, P = 100n * U, k = () => PublicKey.unique();
/** a pool of $10,000: a side may hold 20 contracts, half of that without a crowd fee. `users`: contracts others are long; `mine`: this wallet */
const pool = (users: bigint, mine: bigint, nowSlot = 10n): LimitsInput => { const oi = users + mine; return { ...fixtureLimits, nowSlot: fixtureLimits.nowSlot + nowSlot, cfg: { ...fixtureLimits.cfg, spreadBps: 100n, minAgeSlots: 0n, rcLong: oi, rcShort: 0n }, lpSigned: -oi, taker: { signed: mine, recSigned: mine }, market: { ...fixtureLimits.market, imBps: 2_000n, mmBps: 1_000n, oiLong: oi, oiShort: oi, rawBasisLong: oi, rawBasisShort: oi }, book: { loss: 0n, closeWinners: false } } as unknown as LimitsInput; };
const seat = (seq: bigint, size: bigint, o: Partial<SeatView> = {}): SeatView => ({ address: k(), at: 1, seat: { seq }, account: { positions: size ? [{ side: size > 0n ? "long" : "short", size: size < 0n ? -size : size, notional: 0n }] : [] }, ...o } as unknown as SeatView);
const setup = (i: LimitsInput, s: SeatView | null) => { const cfg = k(), me = k(), list = [{ address: k(), bySeat: true, riskCfg: cfg, seat: s, position: null, limitsInput: i, limits: null } as unknown as MarketItem]; return { key: live.seatKey(cfg, me), now: () => live.withLiveSeats(list, me, live.liveSeats())![0]! }; };
const buy = (i: LimitsInput | null | undefined, held: bigint) => expectedFill({ limits: i, prices: [P, P, P], mark: P, capUsd: null, held, buys: true, qty: U, feeBps: 10n })!;

describe("the pool in the ticket", () => {
  it("an own fill is in it in the same frame: the next order's price is the one of the pool after that fill", () => {
    const m = setup(pool(0n, 0n), seat(1n, 0n)); expect(buy(m.now().limitsInput, 0n).crowdBps).toBe(0n);
    live.tellSeat(m.key, seat(2n, 14n * U, { ahead: true, at: 10 }));
    const e = buy(m.now().limitsInput, 14n * U); expect(e.crowdBps).toBeGreaterThan(0n); expect(e).toEqual(buy(pool(0n, 14n * U), 14n * U)); expect(m.now().limitsInput).toEqual(pool(0n, 14n * U));
  });
  it("closing, turning round, and a first position beside others'", () => {
    for (const [users, was, held] of [[5n, 3n, 0n], [5n, 3n, -2n], [0n, 0n, 4n], [6n, 0n, 4n]] as const) {
      const m = setup(pool(users * U, was * U), seat(1n, was * U)); live.tellSeat(m.key, seat(2n, held * U, { ahead: true, at: 10 })); const i = m.now().limitsInput!;
      expect(i.lpSigned).toBe(-(users + held) * U); expect(i.taker!.signed).toBe(held * U); expect(i.market.oiLong).toBe(i.market.oiShort); expect(i.market.oiLong).toBe((users + (held > 0n ? held : 0n)) * U);
      expect([i.cfg.rcLong, i.cfg.rcShort]).toEqual([(users + (held > 0n ? held : 0n)) * U, held < 0n ? -held * U : 0n]);
    }
  });
  it("what others did counts as soon as the seat's own read shows it, not only with the next list; an older answer changes nothing", () => {
    const m = setup(pool(0n, 0n, 10n), seat(1n, 0n)); live.tellPool(m.key, pool(14n * U, 0n, 11n));
    expect(buy(m.now().limitsInput, 0n).crowdBps).toBeGreaterThan(0n); expect(m.now().limits).not.toBeNull();
    live.tellPool(m.key, pool(0n, 0n, 9n)); expect(m.now().limitsInput!.lpSigned).toBe(-14n * U);
    // the read is from before the wallet's fill: the fill is added to it once
    live.tellSeat(m.key, seat(2n, 2n * U, { ahead: true, at: 10 })); expect(m.now().limitsInput!.lpSigned).toBe(-16n * U);
    live.tellPool(m.key, pool(14n * U, 2n * U, 12n)); expect(m.now().limitsInput!.lpSigned).toBe(-16n * U);
  });
});
