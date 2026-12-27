// @vitest-environment node
/** The trading fee on the real programs: counted on the market's own price, not on the price of the fill, so a buy above it and a sell below it cost the same. The page says that sum before the press (seat/cost.ts, after-order.ts). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { afterOrder } from "@/lib/engine/after-order";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld, sitDown } from "./real-world";

const PRICE = 100n * U + 37n, MONEY = 2_000n * U, QTY = 3n * U;
afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });
describe.skipIf(!SDK)("what an opening costs", () => {
  for (const buys of [true, false]) it(`${buys ? "a buy 1 % above" : "a sell 1 % below"} the market's price: 1 % and 0.1 % of what it is worth at that price, as the page says`, async () => {
    const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    await sitDown(s, MONEY, QTY, buys); invalidateReads();
    const v = (await readSeatView(s.ctx, s.x.keys, s.wallet.publicKey))!, m = s.w.market(s.x.market) as { markPrice: bigint; tradeFeeBps: bigint }, paid = MONEY - v.account.equity; expect(m.tradeFeeBps).toBe(10n);
    const said = afterOrder({ held: 0n, buys, qty: QTY, px: (m.markPrice * (buys ? 101n : 99n)) / 100n, mark: m.markPrice, feeBps: m.tradeFeeBps, mmBps: 1_000n, minMm: 0n, imBps: 2_000n, equity: MONEY, others: false }).cost;
    expect(paid).toBe(3_300_004n); expect(paid - said).toBeGreaterThanOrEqual(0n); expect(paid - said).toBeLessThanOrEqual(8n); // whole atoms, always rounded against the trader; on the fill's price it would be 3,000 more or less
  }, 60_000);
});
