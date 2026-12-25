// @vitest-environment node
/**
 * Repro + Control for Idea #13 (real programs):
 * `freeOf` (`lib/engine/addons/seat/free.ts:25-30`):
 * `freeOf` sets `slot = max(core.slot, i.nowSlot)` and simulates `withdrawable` & `simulateRefresh`
 * against `core.market` (from `v.core`, read at `core.slot`) even when `i.nowSlot > core.slot` and
 * `i.market` has a newer `lastOracleSlot`!
 * Whenever `i.nowSlot - core.market.lastOracleSlot > core.market.maxStaleness` (while `i.market`
 * IS fresh at `i.nowSlot`!), `freeOf` thinks the market is STALE and returns `0n`, disabling
 * `SeatMoney`'s Withdraw button (`disabled={... || (!!pos && free === 0n)}`) on a healthy market!
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { readLimitsInput, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const PRICE = 100n * U;

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

describe.skipIf(!SDK)("aw2-06: freeOf returns 0n (locking Withdraw) when limitsInput.nowSlot advances past old v.core.market staleness even though market IS fresh", () => {
  it("control: when v.core and limitsInput are from the same fresh slot, freeOf returns > $400 free", async () => {
    const s = await realWorld("user", PRICE);
    const { x, wallet, ctx } = s;
    const acc = await sitDown(s, 500n * U, 1n * U, true); // $500 collateral, $100 notional -> >$450 free!

    const view = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const lim = (await readLimitsInput(ctx, x.keys.cfg, acc)).input;
    const free = freeOf(view.account, lim, view.core);
    expect(free).not.toBeNull();
    expect(free!).toBeGreaterThan(400n * U);
  }, 60_000);

  it("repro: v.core read earlier (fresh then), then oracle updates and limitsInput advances past old v.core.market's maxStaleness -> freeOf returns 0n on a completely fresh market!", async () => {
    const s = await realWorld("user", PRICE);
    const { w, x, wallet, ctx } = s;
    const acc = await sitDown(s, 500n * U, 1n * U, true);

    // 1. Seat view read at t0 (fresh!)
    const olderView = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    expect(freeOf(olderView.account, (await readLimitsInput(ctx, x.keys.cfg, acc)).input, olderView.core)!).toBeGreaterThan(400n * U);

    // 2. Time advances past maxStaleness of olderView.core.market, WITH fresh oracle updates along the way!
    const maxStale = w.market(x.market).maxStaleness;
    w.warp(maxStale / 2n); w.post(x, PRICE); w.crank(x);
    w.warp(maxStale / 2n + 20n); w.post(x, PRICE); w.crank(x);

    // 3. limitsInput refreshes (nowSlot > olderView.core.market.lastOracleSlot + maxStaleness, AND limitsInput.market IS fresh!)
    invalidateReads();
    const freshLim = (await readLimitsInput(ctx, x.keys.cfg, acc)).input;
    const now = w.market(x.market); expect(freshLim.nowSlot - now.lastOracleSlot < now.maxStaleness).toBe(true); expect(freshLim.nowSlot > olderView.core!.market.lastOracleSlot + maxStale).toBe(true);

    // 4. SeatMoney computes freeOf(olderView.account, freshLim, olderView.core) before next seat poll!
    const free = freeOf(olderView.account, freshLim, olderView.core);
    expect(free!).toBeGreaterThan(400n * U);
  }, 60_000);
});
