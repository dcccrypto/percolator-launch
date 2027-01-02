/** The split of a position's result, checked against the chain's own accounting (SDK copy of Core: trade and price counters) on a real market account: long and short, adds, a partial close, funding both ways. */
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { moveCounters, parseMarket, unsettledPnl, type Market, type Portfolio } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import { __forgetEntriesForTest, addFill, noteFill, seatBook } from "@/lib/engine/addons/seat/entry";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import type { SeatView } from "@/lib/engine/addons/seat/read";

const MARKET = Buffer.from("TUtUUAAAAAAtAAAAAAAAAGfAlqEmEmCcyB1dLr2CGEc4DyPzy9EX/KYi2DNfJqo6cFWMaZSMQJA+ix7yc1zDmmMWe4kIVDOTNNI2IKqjaeWsXad1frU4zOk0msKFOXoTz7SzoXwkwFX6gJKwBXzyagAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAZiwy75XZLb7u6QLjNUOM9ghX/3Qu2E9lGMjdoVrPTsOLN99FAZEDAZKH+1r1c/rRX3zWLqmPLsW3APScjT0pcNAHAAAAAAAA6AMAAAAAAAAyAAAAAAAAAAoAAAAAAAAAWgAAAAAAAADtU1VHCAAAAOgDAAAAAAAAlBEAAAAAAAAAAAAABQAAAN1aBAAAAAAAhpIAAAAAAABYIAAAAAAAQF8bG6oAAABAoeTkVf///z/MK0ZlAAAAAMwrRmUAAAAAzCtGZQAAAADMK0ZlAAAAAAMAAAAAAAAA4EFeAAAAAAAAAAAAAAAAACYzYQAAAAAAAAAAAAAAAAAAwusLAAAAAG5IKwAAAAAAAAAAAAAAAAAAAAAAAAAAAA==", "base64");
const U = 1_000_000n, key = Keypair.generate().publicKey, m = parseMarket(MARKET), Q = 4n * U * U / m.markPrice * 25n, SLOT = m.lastOracleSlot + 1n;
const lean = { accountOf: (...a: Parameters<LeanAdapter["accountOf"]>) => LeanAdapter.prototype.accountOf.apply({ client: { symbolOf: () => "T" }, deployment: { programs: {} } } as never, a) } as never;
const start = { address: key, seat: { seq: 4n, portfolio: key }, account: { positions: [] }, core: { key, market: m, slot: SLOT, portfolio: { dex: m.dex, owner: Keypair.generate().publicKey, matcherCtx: PublicKey.default, capital: 400n * U, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [] } as Portfolio } } as unknown as SeatView;
/** a fill the way the page notes it: on top of the state it was signed for */
const fill = (v: SeatView, buys: boolean, qty: bigint, px: bigint): SeatView => { noteFill(v, { buys, qty, px }); const after = afterFill({ lean }, v, buys, { px, qty }); expect(after, "the chain takes this trade").not.toBeNull(); return after!; };
/** the market moves: price, and funding paid by longs (`longsPay`) or shorts */
const move = (v: SeatView, price: bigint, funding: bigint, longsPay: boolean): SeatView => { const mk: Market = v.core!.market, k = moveCounters(mk, price, !longsPay, funding); return { ...v, core: { ...v.core!, market: { ...mk, ...k, markPrice: price } } }; };
/** what the account is worth on the chain: capital, locked margin, gains booked but not yet paid out, and what the position has not booked */
const worth = (v: SeatView) => { const p = v.core!.portfolio; return p.capital + p.totalLockedMm + p.legs.filter((l) => l.side !== 0).reduce((s, l) => s + l.posPnl + unsettledPnl(v.core!.market, l), 0n); };
const parts = (v: SeatView) => pnlParts(seatBook(v)!, v.core!.market, v.core!.market.markPrice, m.tradeFeeBps)!;
/** a few millionths of a dollar: the chain rounds each of its own divisions */
const near = (a: bigint, b: bigint, what: string) => expect(a - b >= -10n && a - b <= 10n, `${what}: ${a} / ${b}`).toBe(true);
beforeEach(() => { __forgetEntriesForTest(); localStorage?.clear?.(); });

describe("the parts of a result are the chain's", () => {
  const P0 = m.markPrice, F = (P0 * 10_000n) / 500n; // a funding step of 0.2 % of the price, in counter units
  for (const long of [true, false]) for (const longsPay of [true, false]) it(`${long ? "long" : "short"}, ${longsPay ? "longs" : "shorts"} pay funding`, () => {
    const px = long ? (P0 * 101n) / 100n : (P0 * 99n) / 100n, open = fill(start, long, Q, px);
    const then = move(move(open, (P0 * 102n) / 100n, F, longsPay), (P0 * 97n) / 100n, F, longsPay), p = parts(then);
    near(p.entryCost!, (Q * (long ? px - P0 : P0 - px)) / U, "entry cost is the distance from the price then"); near(p.priceMove, ((long ? 1n : -1n) * Q * ((P0 * 97n) / 100n - P0)) / U, "price move");
    expect(p.funding! > 0n).toBe(long ? !longsPay : longsPay); near(p.funding! < 0n ? -p.funding! : p.funding!, (Q * 2n * F) / (U * 10_000n), "two funding steps");
    near(p.net, worth(then) - worth(start), "net against the chain");
  });
  it("added to and partly closed: the open part keeps its own parts, and they still add up to the chain", () => {
    let v = fill(start, true, Q, (P0 * 101n) / 100n);
    v = move(v, (P0 * 104n) / 100n, F, true); v = fill(v, true, Q, (P0 * 105n) / 100n); v = move(v, (P0 * 103n) / 100n, F, true);
    const both = parts(v); near(both.net, worth(v) - worth(start), "two lots");
    const out = fill(v, false, Q / 2n, v.core!.market.markPrice), rest = parts(out);
    near(rest.net, (both.net * 3n) / 4n, "three quarters stay"); near(rest.funding!, (both.funding! * 3n) / 4n, "their funding");
    const later = move(out, (P0 * 99n) / 100n, F, false);
    near(parts(later).net + both.net / 4n, worth(later) - worth(start), "with the quarter that was closed");
  });
  it("turned round: only the new side, from its own fill", () => {
    let v = fill(start, true, Q, P0); v = move(v, (P0 * 103n) / 100n, F, true);
    const before = worth(v); v = fill(v, false, Q * 2n, v.core!.market.markPrice); v = move(v, (P0 * 101n) / 100n, F, true);
    near(parts(v).net, worth(v) - before, "the short since it began");
  });
  it("the fee is on the opening's value; a position seen from the chain alone says what it does not know", () => {
    const v = fill(start, true, Q, (P0 * 101n) / 100n), with_ = pnlParts(seatBook(v)!, v.core!.market, P0, 10n)!;
    expect(with_.fee).toBe((Q * P0 * 10n) / (U * 10_000n));
    const blind = pnlParts({ seq: 5n, held: Q, cost: Q * ((P0 * 101n) / 100n) }, v.core!.market, P0, 10n)!;
    expect([blind.entryCost, blind.funding]).toEqual([null, null]); near(blind.net, -((Q * ((P0 * 101n) / 100n - P0)) / U) - blind.fee, "price since the fill price, less the fee");
  });
  it("the live price moves the price part and the net, and nothing else", () => {
    const v = fill(start, true, Q, (P0 * 101n) / 100n), m = v.core!.market, up = (P0 * 102n) / 100n, chain = pnlParts(seatBook(v)!, m, P0, 10n)!, live = pnlParts(seatBook(v)!, m, P0, 10n, up)!, gain = (Q * (up - m.markPrice)) / U;
    expect(live).toEqual({ ...chain, priceMove: chain.priceMove + gain, net: chain.net + gain }); expect(pnlParts(seatBook(v)!, m, P0, 10n, null)).toEqual(chain);
  });
  it("a book keeps the split only while every fill of the position had it", () => {
    const lot = { buys: true, qty: 10n, px: 100n, mark: 99n, k: 7n }, a = addFill({ held: 0n, cost: 0n }, lot);
    expect(a).toEqual({ held: 10n, cost: 1_000n, mark: 990n, k: 70n });
    expect(addFill(a, { buys: true, qty: 10n, px: 100n })).toEqual({ held: 20n, cost: 2_000n });
    expect(addFill({ held: 10n, cost: 1_000n }, lot)).toEqual({ held: 20n, cost: 2_000n });
    expect(addFill({ held: 10n, cost: 1_000n }, { ...lot, buys: false, qty: 30n })).toEqual({ held: -20n, cost: 2_000n, mark: 1_980n, k: 140n });
  });
});
