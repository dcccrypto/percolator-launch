// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-08:
 * `AccountPanel` (`components/lean/app/shared.tsx:151`) computes `nowFree` using
 * `acct.capital + acct.lockedMargin - acct.totalInitialMargin`, omitting unrealized losses (`acct.equity`),
 * overstating withdrawable cash by nearly 3x ($36.70 vs Core's actual $12.70) while a position is in loss,
 * so `AccountPanel` suppresses the over-limit warning and Core `Withdraw` rejects the withdrawal with `107`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { withdrawable, companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { nowFreeOf } from "@/lib/engine/addons/seat/free";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const RC = companions.riskController;
const PRICE = 100n * U;
const least = (a: bigint, b: bigint): bigint => { const v = a < b ? a : b; return v > 0n ? v : 0n; };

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

async function setupLossAccount() {
  const s = await realWorld("user", PRICE);
  const { w, x, ctx } = s;
  for (let i = 0; i < 6; i++) {
    w.warp(120n); w.post(x, PRICE); w.crank(x);
    w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]);
  }
  const acc = await sitDown(s, 100n * U, 3n * U, true); // LONG 3 @ $100 ($300 on $100)
  stepUserPrice(s, 90n * U); // -$30 unrealized loss
  const pf = w.portfolio(acc), mkt = w.market(x.market), slot = w.slot as bigint;
  const acct = ctx.lean.accountOf(acc, pf, new Map([[x.market.toBase58(), mkt]]), slot);
  const coreFree = withdrawable(pf, new Map([[x.market.toBase58(), mkt]]), slot).amount;
  return { acct, coreFree };
}

describe.skipIf(!SDK)("aw-app-truth-1225-08: AccountPanel nowFree ignores unrealized losses", () => {
  it("REPRO: shared.tsx:151 nowFree overstates withdrawable cash by $24 on -$30 loss", async () => {
    const { acct, coreFree } = await setupLossAccount();
    const uiNowFree = nowFreeOf(acct);
    console.log("REPRO-08:", {
      capital: acct.capital.toString(),
      lockedMargin: acct.lockedMargin.toString(),
      equity: acct.equity.toString(),
      totalIM: acct.totalInitialMargin.toString(),
      uiNowFree: uiNowFree.toString(),
      coreFree: coreFree.toString(),
    });
    // before the fix: uiNowFree = $36.70 vs real Core withdrawable = $12.70!
    expect(uiNowFree <= coreFree).toBe(true);
  }, 60_000);

  it("CONTROL (passes with fix): using min(capital + lockedMargin, equity) - totalIM never overstates Core withdrawable", async () => {
    const { acct, coreFree } = await setupLossAccount();
    const eff = acct.equity < acct.capital + acct.lockedMargin ? acct.equity : acct.capital + acct.lockedMargin;
    const fixedNowFree = least(acct.capital + (acct.bookedFlat ?? 0n), eff + (acct.bookedFlat ?? 0n) - acct.totalInitialMargin);
    expect(fixedNowFree <= coreFree).toBe(true);
    expect(fixedNowFree).toBeGreaterThan(0n);
  }, 60_000);
});
