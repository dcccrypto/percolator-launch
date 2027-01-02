/** How much a side of a user token's market may hold: a fifth of the pool at first, less after a loss (percolator-lean RiskController `bookRoom`, `sideMost`). */
import { describe, expect, it } from "vitest";
import { limitsView, maxOrderQty, poolRoom, previewOrder, sideMost, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { poolLostLine, tradeGate } from "@/lib/engine/addons/views/quote";
import { pricedInput } from "@/lib/engine/addons/seat/cost";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, rich = 10n ** 30n, calm: LimitsInput = { ...fixtureLimits, lpEquity: 1_000n * U, book: { loss: 0n, closeWinners: false } }; // price 100, so 1 contract = $100
describe("the room of a user token's pool", () => {
  it("is a fifth of the pool, nothing after a loss of a tenth, and never more than the token's own limit", () => {
    expect([poolRoom(1_000n * U), poolRoom(1_000n * U, 50n * U), poolRoom(1_000n * U, 100n * U), poolRoom(1_000n * U, 500n * U)]).toEqual([200n * U, 100n * U, 0n, 0n]);
    expect(sideMost(calm)).toBe(2n * U); expect(sideMost({ ...calm, book: { loss: 50n * U, closeWinners: false } })).toBe(U); expect(sideMost({ ...calm, capUsd: 150n * U })).toBe(1_500_000n);
    expect(sideMost({ ...calm, cfg: { ...calm.cfg, lambdaBps: 50_000n } })).toBe(2n * U); expect(sideMost({ ...calm, cfg: { ...calm.cfg, lambdaBps: 5_000n } })).toBe(U); // the creator's dial can lower it, not raise it
    expect(sideMost({ ...calm, book: undefined })).toBe(10n * U); // a pool on a public feed has no book
  });
  it("is what the page shows and what an order is stopped at", () => {
    expect(limitsView(calm).roomBuy).toBe(2n * U); expect(maxOrderQty(calm, { buys: true, equity: rich })).toBe(2n * U); expect(previewOrder(calm, { buys: true, qty: 2n * U + 1n, equity: rich })).toMatchObject({ ok: false, code: 1024 });
    expect(tradeGate(calm, true, 3n * U).block).toBe("This order is too large: max about 2 right now. Try a smaller size.");
    expect(limitsView({ ...calm, market: { ...calm.market, oiLong: U }, lpSigned: -U, cfg: { ...calm.cfg, rcLong: U } }).roomBuy).toBe(U);
  });
  it("the leverage follows the pool, not the token's limit; the fee starts at half of the smaller limit", () => {
    const small = pricedInput(calm, 100n * U, 100n * U, 0n)!; expect(small.lpEquity).toBe(calm.lpEquity); expect(sideMost(small)).toBe(U); expect(limitsView(small).maxLevX100).toBe(limitsView(calm).maxLevX100);
    const px = (i: LimitsInput) => { const v = previewOrder(i, { buys: true, qty: 900_000n, equity: rich }); return v.ok ? v.execPrice : 0n; }; expect(px(small)).toBeGreaterThan(px(calm));
  });
  it("after a large loss nothing opens, in plain words, and a close is never held back", () => {
    const lost = { ...calm, book: { loss: 100n * U, closeWinners: false }, taker: { signed: U, recSigned: U } };
    expect(tradeGate(lost, true, U).block).toMatch(/no new positions for now\. It opens again by itself in about an hour\. You can always close/); expect(tradeGate(lost, false, U).block).toBeNull();
    // a tenth of the pool is forgotten a day: a fifth lost = a day, a half = four days, half of what was there before = nine days
    expect(poolLostLine(1_000n * U, 200n * U)).toContain("in about 25 hours"); expect(poolLostLine(1_000n * U, 500n * U)).toContain("in about 4 days"); expect(poolLostLine(500n * U, 500n * U)).toContain("in about 9 days"); expect(poolLostLine(0n, U)).not.toContain("opens again");
  });
});
