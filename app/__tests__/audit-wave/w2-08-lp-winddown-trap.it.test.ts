// @vitest-environment node
/**
 * Repro + Control for Idea #5:
 * `settledBook` (`lib/engine/addons/views/lp-withdraw.ts:62-75`) + `LiquidityWithdrawPanel.tsx:76-77`:
 * On a WINDDOWN market where all active legs are already cleared (`activeLegs === 0n`) and the LP
 * has a flat winning leg (`rawBasis === 0n, posPnl > 0n`) with `capital === 0n` (e.g., LP already
 * withdrew its capital while leaving its booked `posPnl` waiting for resolution):
 *  - `settledBook` computes `clear = false, resolve = true, claim = own.index`, AND `paid = false`
 *    (because `market.status === STATUS.WINDDOWN`, not `STATUS.RESOLVED`!).
 *  - Therefore `book.capital = now.capital + 0n + 0n = 0n`!
 *  - `LiquidityWithdrawPanel` disables BOTH "Full balance" (`b.capital === 0n`) AND "Withdraw"
 *    (`!amount || amount <= 0n`), AND `planLpWithdraw` / `withdrawPress` rejects any `amount > 0n`
 *    if checked against `book.capital` — trapping the LP's entire winning profit in the UI!
 * Run with real programs via scripts/real.sh.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDeadLeg, refreshPortfolio, resolveMarket, startWindDown, companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U, poolsFromBeforeTheLock } from "../engine/addons/real-world";
import { readLiquidity, planLpWithdraw } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

poolsFromBeforeTheLock();

const RC = companions.riskController;
const PRICE = 100n * U;

function stepUserPrice(s: Awaited<ReturnType<typeof realWorld>>, target: bigint) {
  const { w, x, desk } = s;
  for (let i = 0; i < 120; i++) {
    const cur = w.market(x.market).markPrice;
    if (cur === target) break;
    const step = (cur * 80n) / 10_000n || 1n;
    const next = target > cur ? (cur + step > target ? target : cur + step) : (cur - step < target ? target : cur - step);
    w.warp(30n); w.post(x, next); w.crank(x); desk.price = next;
  }
}

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

async function setupFlatWinnerWinddown() {
  const s = await realWorld("user", PRICE);
  const { w, x, ctx } = s;
  for (let i = 0; i < 6; i++) {
    w.warp(120n); w.post(x, PRICE); w.crank(x);
    w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]);
  }
  const acc = await sitDown(s, 1_000n * U, 20n * U, true); // LONG 20 @ $100
  stepUserPrice(s, 85n * U); // Trader loses $300, LP gains $300
  w.warp(w.market(x.market).maxStaleness + 10n);
  w.send([startWindDown(w.programs.percolator, { market: x.market })]).must();
  // Trader clears dead leg first
  w.send([
    refreshPortfolio(w.programs.percolator, { dex: x.keys.dex, portfolio: acc, markets: [x.market] }),
    clearDeadLeg(w.programs.percolator, { market: x.market, portfolio: acc }),
  ]).must();
  // LP clears its dead leg (say via another tool/keeper or after withdrawing capital) WITHOUT resolving yet:
  w.send([
    refreshPortfolio(w.programs.percolator, { dex: x.keys.dex, portfolio: x.keys.lpPortfolio, markets: [x.market] }),
    clearDeadLeg(w.programs.percolator, { market: x.market, portfolio: x.keys.lpPortfolio }),
  ]).must();
  // Now withdraw LP's existing capital so capital === 0n while posPnl === $300 waits on resolveMarket + claimResolved!
  invalidateReads();
  const stMid = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: x.creator.publicKey });
  // Take out all current capital (without resolving, e.g. via plain lpWithdraw or before resolve)
  const cap = w.portfolio(x.keys.lpPortfolio).capital;
  if (cap > 0n) {
    const plainPlan = await planLpWithdraw(ctx, { owner: x.creator.publicKey, st: { ...stMid, steps: [] }, amount: cap });
    w.send(plainPlan.instructions, [x.creator]).must();
  }
  invalidateReads();
  return { s, w, x, ctx };
}

describe.skipIf(!SDK)("aw2-08: WINDDOWN LP with flat winning leg (posPnl > 0, capital = 0) gets book.capital = 0 and locked UI", () => {
  it("control: once market is already RESOLVED, readLiquidity includes claimable(posPnl) in book.capital so LP can withdraw", async () => {
    const { w, x, ctx } = await setupFlatWinnerWinddown();
    // Resolve externally first
    w.send([resolveMarket(w.programs.percolator, { market: x.market })]).must();
    invalidateReads();
    const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: x.creator.publicKey });
    expect(st.book!.capital).toBe(300n * U);
    const plan = await planLpWithdraw(ctx, { owner: x.creator.publicKey, st, amount: st.book!.capital });
    expect(w.send(plan.instructions, [x.creator]).ok).toBe(true);
  }, 60_000);

  it("repro: while market is still WINDDOWN with activeLegs=0, settledBook sets resolve=true & claim=0, YET omits claimable(posPnl) from book.capital (showing 0.00 USDC and disabling Full balance & Withdraw)", async () => {
    const { w, x, ctx } = await setupFlatWinnerWinddown();
    const mkt = w.market(x.market);
    const pf = w.portfolio(x.keys.lpPortfolio);
    expect(mkt.activeLegs).toBe(0n);
    expect(pf.capital).toBe(0n);
    expect(pf.legs[0]!.posPnl).toBe(300n * U);

    const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: x.creator.publicKey });
    console.log("REPRO-08 (WINDDOWN flat LP winner):", {
      status: st.statusName,
      steps: st.steps.length,
      displayedCapital: st.book!.capital.toString(),
      pendingPnl: st.book!.pendingPnl.toString(),
    });
    expect(st.steps.map((q) => q.data[0]).slice(-2)).toEqual([16, 17]); // the market is settled and the gain claimed on the way
    // Expected: since planLpWithdraw resolves and claims in the same tx, book.capital must include the claimable payout (> 0n) so Full balance / Withdraw is NOT disabled!
    expect(st.book!.capital).toBe(300n * U);
  }, 60_000);
});
