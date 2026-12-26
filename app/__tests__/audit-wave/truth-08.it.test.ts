// @vitest-environment node
/**
 * aw-app-truth-1225-08: what the page calls free never overstates what Core lets out, while a position is in loss (the old figure said $36.70 against Core's $12.70).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { withdrawable, companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { __clearProofsForTest, readLimitsInput } from "@/lib/engine/addons/views/rc";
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

async function setupLossAccount(size = 3n) {
  const s = await realWorld("user", PRICE);
  const { w, x, ctx } = s;
  for (let i = 0; i < 6; i++) {
    w.warp(120n); w.post(x, PRICE); w.crank(x);
    w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]);
  }
  const acc = await sitDown(s, 100n * U, size * U, true); // LONG `size` @ $100 ($300 on $100 at 3)
  stepUserPrice(s, 90n * U); // -$30 unrealized loss
  const pf = w.portfolio(acc), mkt = w.market(x.market), slot = w.slot as bigint;
  const acct = ctx.lean.accountOf(acc, pf, new Map([[x.market.toBase58(), mkt]]), slot);
  const coreFree = withdrawable(pf, new Map([[x.market.toBase58(), mkt]]), slot).amount;
  const rules = (await readLimitsInput(ctx, x.keys.cfg, null)).input;
  return { acct, coreFree, rules, core: { portfolio: pf, key: x.market, market: mkt, slot } };
}

describe.skipIf(!SDK)("aw-app-truth-1225-08: what is called free counts unrealized losses", () => {
  // at 3 the margin at the market's leverage takes all there is, so free is nothing; at 1 something is left, and it is still inside Core's figure
  for (const size of [3n, 1n]) it(`long ${size}, in loss: not more than Core would let out, from the account alone and from the chain's own state of the seat`, async () => {
    const { acct, coreFree, rules, core } = await setupLossAccount(size);
    const free = freeOf(acct, rules)!, fromChain = freeOf(acct, rules, core)!;
    console.log("REPRO-08:", { size, capital: acct.capital, lockedMargin: acct.lockedMargin, equity: acct.equity, totalIM: acct.totalInitialMargin, free, fromChain, coreFree });
    expect(free <= coreFree).toBe(true);
    expect(fromChain <= coreFree).toBe(true);
    if (size === 1n) { expect(free).toBeGreaterThan(0n); expect(fromChain).toBeGreaterThan(0n); }
  }, 60_000);
});
