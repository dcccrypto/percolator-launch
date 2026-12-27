/** The figures of the Stake page: the fees of a week are the program's own deposits and nobody else's, and a yearly figure needs a whole week. */
import { describe, expect, it } from "vitest";
import { ROWS_ASKED, WEEK_MS, bornOf, feesOfWeek, yearlyPct, type FeeRow } from "@/lib/engine/addons/views/stake";

const NOW = Date.parse("2026-12-27T12:00:00Z"), DAY = 86_400_000;
const row = (actor: string, amount: string | null, ago: number, kind = "buffer_deposit"): FeeRow => ({ kind, actor, amount, block_time: new Date(NOW - ago).toISOString() });

describe("fees of the last 7 days", () => {
  it("sums what the fee payer put in, not a stake, not a withdrawal, not what is older", () => {
    expect(feesOfWeek([row("payer", "1200000", DAY), row("payer", "300000", 6 * DAY), row("somebody", "500000000", DAY), row("payer", "9000000", 8 * DAY), row("payer", "7000000", DAY, "buffer_withdraw")], "payer", NOW))
      .toEqual({ sum: 1_500_000n, atLeast: false });
  });
  it("an empty record is nothing earned, and a row that cannot be told is no sum at all", () => {
    expect(feesOfWeek([], "payer", NOW)).toEqual({ sum: 0n, atLeast: false });
    expect(feesOfWeek([row("payer", null, DAY)], "payer", NOW)).toBeNull();
    expect(feesOfWeek([{ kind: "buffer_deposit", actor: "payer", amount: "1" }], "payer", NOW)).toBeNull();
  });
  it("a list that is cut within the week says that there was more", () => {
    const full = Array.from({ length: ROWS_ASKED }, () => row("payer", "1", DAY));
    expect(feesOfWeek(full, "payer", NOW)).toEqual({ sum: BigInt(ROWS_ASKED), atLeast: true });
    expect(feesOfWeek([...full.slice(1), row("payer", "1", 8 * DAY)], "payer", NOW)).toEqual({ sum: BigInt(ROWS_ASKED - 1), atLeast: false });
  });
});

describe("the yearly figure", () => {
  const week = { sum: 7_000_000n, atLeast: false }, money = 3_650_000_000n;
  it("is the week's fees over a year against what is in the fund", () => { expect(yearlyPct(week, money, NOW - WEEK_MS, NOW)).toBeCloseTo(10, 6); });
  it("is left out for a market younger than a week, without its birth in the record, for a cut list and for an empty fund", () => {
    expect(yearlyPct(week, money, NOW - WEEK_MS + 1, NOW)).toBeNull();
    expect(yearlyPct(week, money, undefined, NOW)).toBeNull();
    expect(yearlyPct({ ...week, atLeast: true }, money, NOW - WEEK_MS, NOW)).toBeNull();
    expect(yearlyPct(week, 0n, NOW - WEEK_MS, NOW)).toBeNull();
    expect(yearlyPct(null, money, NOW - WEEK_MS, NOW)).toBeNull();
  });
});

describe("when a market was made", () => {
  it("is the newest record of its address, in either order of the list; a record without a time does not count", () => {
    const rows = [{ slab_address: "a", block_time: "2026-12-20T00:00:00Z" }, { slab_address: "a", block_time: "2026-12-01T00:00:00Z" }, { slab_address: "a", block_time: null }, { slab_address: "b", block_time: null }];
    for (const list of [rows, [...rows].reverse()]) expect([...bornOf(list)]).toEqual([["a", Date.parse("2026-12-20T00:00:00Z")]]);
  });
});
