// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-03:
 * `readLiquidity` & `planLpWithdraw` (`lib/engine/addons/views/lp-withdraw.ts:55-96`,
 * `components/lean/addons/LiquidityWithdrawPanel.tsx:66-73`):
 *   (A) `readLiquidity` displays raw pre-refresh `pf.capital` and omits unsettled PnL from the LP's open leg,
 *       so on a `WINDDOWN` market with an unsettled LP loss (-$300), "Market liquidity" overstates the LP's
 *       real balance by $300 and clicking "Full balance" submits an amount that FAILS on chain (`108`).
 *   (B) On `WINDDOWN`, `planLpWithdraw` NEVER calls `clearDeadLeg` on `cfg.lpPortfolio` (unlike `releaseGain`
 *       at `seat/plans.ts:76`!). Even after ALL traders have cleared their legs, the LP's dead leg stays open
 *       and traps the LP's locked IM on `LpWithdraw` (`107`) — clicking "Full balance" fails with `107` even
 *       when the LP has a $300 gain, and the LP cannot withdraw 100% of their liquidity until someone else clears
 *       the LP's dead leg!
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearDeadLeg, refreshPortfolio, startWindDown, withdrawable, companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readLiquidity, planLpWithdraw } from "@/lib/engine/addons/views/lp-withdraw";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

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

async function setupWinddown(traderWins: boolean, clearTrader: boolean) {
  const s = await realWorld("user", PRICE);
  const { w, x, ctx } = s;
  for (let i = 0; i < 6; i++) {
    w.warp(120n); w.post(x, PRICE); w.crank(x);
    w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]);
  }
  const acc = await sitDown(s, 1_000n * U, 20n * U, true); // LONG 20 @ $100 ($2,000)
  stepUserPrice(s, traderWins ? 115n * U : 85n * U); // +/- $300 unsettled PnL
  w.warp(w.market(x.market).maxStaleness + 10n);
  w.send([startWindDown(w.programs.percolator, { market: x.market })]).must();
  if (clearTrader) {
    w.send([
      refreshPortfolio(w.programs.percolator, { dex: x.keys.dex, portfolio: acc, markets: [x.market] }),
      clearDeadLeg(w.programs.percolator, { market: x.market, portfolio: acc }),
    ]).must();
  }
  const st = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: x.creator.publicKey });
  const lpAcct = ctx.lean.accountOf(x.keys.lpPortfolio, w.portfolio(x.keys.lpPortfolio), new Map([[x.market.toBase58(), w.market(x.market)]]), w.slot);
  return { s, w, x, ctx, st, lpAcct };
}

describe.skipIf(!SDK)("aw-app-truth-1225-03: LiquidityWithdrawPanel omits unsettled PnL & traps LP dead-leg IM on WINDDOWN", () => {
  it("REPRO A: WINDDOWN LP loss makes readLiquidity overstate balance and 'Full balance' fail with 108", async () => {
    const { w, x, ctx, st, lpAcct } = await setupWinddown(true, false);
    const fullBtnAmount = st.book!.capital;
    const plan = await planLpWithdraw(ctx, { owner: x.creator.publicKey, st, amount: fullBtnAmount });
    const res = w.send(plan.instructions, [x.creator]);
    console.log("REPRO-03A (WINDDOWN LP loss):", {
      displayedCapital: fullBtnAmount.toString(),
      realLpEquity: lpAcct.equity.toString(),
      lpUnsettledPnl: lpAcct.positions[0]?.unsettledPnl.toString(),
      fullBtnExecOk: res.ok,
      fullBtnCode: res.code,
    });
    // the loss is off the balance already; a trader's position is still open, so the program keeps the cover for it (1029, said in words before anybody signs), and never 108
    expect(fullBtnAmount).toBe(lpAcct.equity);
    expect(res.code).toBe(1029);
    const less = await planLpWithdraw(ctx, { owner: x.creator.publicKey, st, amount: fullBtnAmount / 2n });
    expect(w.send(less.instructions, [x.creator]).ok).toBe(true);
  }, 60_000);

  it("REPRO B: WINDDOWN after all traders cleared STILL fails Full balance (107) and traps LP IM because planLpWithdraw never clears LP dead leg", async () => {
    const { w, x, ctx, st } = await setupWinddown(false, true);
    const mkt = w.market(x.market);
    const maxWithoutClear = withdrawable(w.portfolio(x.keys.lpPortfolio), new Map([[x.market.toBase58(), mkt]]), w.slot).amount;
    const fullBtnAmount = st.book!.capital;
    const planFull = await planLpWithdraw(ctx, { owner: x.creator.publicKey, st, amount: fullBtnAmount });
    const resFull = w.send(planFull.instructions, [x.creator]);

    console.log("REPRO-03B (WINDDOWN dead leg traps LP IM):", {
      activeLegsLeft: mkt.activeLegs.toString(),
      displayedCapital: fullBtnAmount.toString(),
      maxWithoutClear: maxWithoutClear.toString(),
      trappedByDeadLeg: (fullBtnAmount - maxWithoutClear).toString(),
      fullBtnExecOk: resFull.ok,
      fullBtnCode: resFull.code,
    });
    expect(mkt.activeLegs).toBe(1n); // ONLY LP's own dead leg remains!
    // before the fix: resFull fails with 107 and ~$300+ of LP capital is trapped!
    expect(resFull.ok).toBe(true);
  }, 60_000);

  it("CONTROL (passes with fix): adding clearDeadLeg on WINDDOWN unlocks trapped IM and lets LP withdraw 100% of capital + lockedMm", async () => {
    const { w, x, ctx, st } = await setupWinddown(false, true);
    const plan = await planLpWithdraw(ctx, { owner: x.creator.publicKey, st, amount: st.book!.capital });
    expect(plan.instructions.length).toBeGreaterThan(3);
    const res = w.send(plan.instructions, [x.creator]);
    expect(res.ok).toBe(true);
    // the gain is paid once the market is settled, which this press did: the next one takes it
    invalidateReads();
    const st2 = await readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: x.creator.publicKey });
    expect(st2.book!.capital).toBe(300n * U);
    w.send((await planLpWithdraw(ctx, { owner: x.creator.publicKey, st: st2, amount: st2.book!.capital })).instructions, [x.creator]).must();
    const after = w.portfolio(x.keys.lpPortfolio);
    expect(res.ok).toBe(true);
    expect(after.legs.every((l) => l.rawBasis === 0n)).toBe(true);
    expect(after.totalLockedMm).toBe(0n);
    expect(after.capital).toBe(0n);
  }, 60_000);
});
