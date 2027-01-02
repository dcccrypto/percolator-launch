/** The seat worked out from a fill, on a real market account (local chain, 25 Dec): the numbers are Core's own, also when the price is far from the mark. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { parseMarket, type Portfolio } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import type { SeatView } from "@/lib/engine/addons/seat/read";

const MARKET = Buffer.from("TUtUUAAAAAAtAAAAAAAAAGfAlqEmEmCcyB1dLr2CGEc4DyPzy9EX/KYi2DNfJqo6cFWMaZSMQJA+ix7yc1zDmmMWe4kIVDOTNNI2IKqjaeWsXad1frU4zOk0msKFOXoTz7SzoXwkwFX6gJKwBXzyagAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAZiwy75XZLb7u6QLjNUOM9ghX/3Qu2E9lGMjdoVrPTsOLN99FAZEDAZKH+1r1c/rRX3zWLqmPLsW3APScjT0pcNAHAAAAAAAA6AMAAAAAAAAyAAAAAAAAAAoAAAAAAAAAWgAAAAAAAADtU1VHCAAAAOgDAAAAAAAAlBEAAAAAAAAAAAAABQAAAN1aBAAAAAAAhpIAAAAAAABYIAAAAAAAQF8bG6oAAABAoeTkVf///z/MK0ZlAAAAAMwrRmUAAAAAzCtGZQAAAADMK0ZlAAAAAAMAAAAAAAAA4EFeAAAAAAAAAAAAAAAAACYzYQAAAAAAAAAAAAAAAAAAwusLAAAAAG5IKwAAAAAAAAAAAAAAAAAAAAAAAAAAAA==", "base64");
const U = 1_000_000n, key = Keypair.generate().publicKey, m = parseMarket(MARKET), Q = 500n * U, YOUNG = m.lastOracleSlot + 1n, OLD = m.lastOracleSlot + m.maxStaleness + 1_000n;
const lean = { accountOf: (...a: Parameters<LeanAdapter["accountOf"]>) => LeanAdapter.prototype.accountOf.apply({ client: { symbolOf: () => "T" }, deployment: { programs: {} } } as never, a) } as never;
const start = { address: key, seat: { seq: 4n, portfolio: key }, account: { positions: [] }, core: { key, market: m, slot: YOUNG, portfolio: { dex: m.dex, owner: Keypair.generate().publicKey, matcherCtx: PublicKey.default, capital: 400n * U, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [] } as Portfolio } } as unknown as SeatView;
const fill = (v: SeatView, buys: boolean, qty: bigint, px: bigint, slot = YOUNG) => afterFill({ lean }, { ...v, core: { ...v.core!, slot } }, buys, { px, qty });
const worth = (v: SeatView) => v.account.capital + v.account.lockedMargin + v.account.positions.reduce((s, x) => s + x.pnl, 0n);

describe("a close is worked out at any price", () => {
  for (const buys of [true, false]) it(`${buys ? "a long" : "a short"}: near and twenty times off; what it costs is exactly the distance from the mark`, () => {
    const open = fill(start, buys, Q, m.markPrice)!; expect(open.account.positions[0]).toMatchObject({ side: buys ? "long" : "short", size: Q }); expect(open.seat.seq).toBe(5n);
    const far = buys ? m.markPrice / 20n : m.markPrice * 2n, off = buys ? m.markPrice - far : far - m.markPrice;
    for (const qty of [Q / 4n, Q]) {
      const at = fill(open, !buys, qty, m.markPrice)!, out = fill(open, !buys, qty, far)!; expect(at).not.toBeNull(); expect(out).not.toBeNull();
      expect(out.account.positions[0]?.size ?? 0n).toBe(Q - qty); expect(worth(at) - worth(out)).toBe((qty * off + U - 1n) / U);
      // the market's own price is too old: at the mark it still closes, at a worse price Core refuses it (106), and so does this
      expect(fill(open, !buys, qty, m.markPrice, OLD)!.account.positions[0]?.size ?? 0n).toBe(Q - qty); expect(fill(open, !buys, qty, far, OLD)).toBeNull();
    }
  });
  it("an opening far from the mark is not something the program would do: nothing is made up", () => { expect(fill(start, true, Q, m.markPrice * 2n)).toBeNull(); expect(fill(start, true, Q, m.markPrice, OLD)).toBeNull(); });

  it("the liquidation price is the one a hand calculation gives, below 1x to 1.95x on both sides; none only where the money covers the whole long", () => {
    expect([m.imBps, m.mmBps]).toEqual([2_000n, 1_000n]);
    for (const buys of [true, false]) for (const pct of [50n, 90n, 101n, 150n, 180n, 195n]) {
      const cap = start.core!.portfolio.capital, qty = (cap * pct * U) / 100n / m.markPrice, v = fill(start, buys, qty, m.markPrice)!, eq = v.account.equity, value = (qty * m.markPrice) / U, B = 10_000n, LINE = 1_250n, got = v.account.positions[0]!.health!.liqPrice;
      const hand = buys ? ((value - eq) * U * B) / (qty * (B - LINE)) : ((eq + value) * U * B) / (qty * (B + LINE)); // equity at that price = 12.5 % of the position there: where op 22 closes a seat on a user's token (20 % to open, 10 % for Core)
      if (hand <= 0n) expect(got).toBeNull(); else { const d = got! - hand; expect(d >= -2n && d <= 2n, `${buys} ${pct}: ${got} / ${hand}`).toBe(true); }
      expect(got === null).toBe(buys && pct < 100n);
    }
  });
});
