// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-04:
 * `freeOf` (`lib/engine/addons/seat/free.ts:19-25`) and `planLeave` (`lib/engine/addons/seat/plans.ts:116`)
 * disagree with certified `risk_controller.so` + `percolator.so` `SeatWithdraw` in both directions:
 *   (A) Stale oracle: `freeOf` reports >$40 free while real `SeatWithdraw` fails (`122`), Core `withdrawable`
 *       returns `0n`, and `planLeave` throws a misleading margin error.
 *   (B) Refresh-payable gain: when `realizedPool` pays an open winning position on refresh, real
 *       `SeatWithdraw` succeeds withdrawing `uiFree + $15`, yet `freeOf` hides ~$20 and `planLeave` blocks it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import nacl from "tweetnacl";
import { simulateRefresh, withdrawable, companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { readLimitsInput, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { freeOf, mustStay, STAY_BPS } from "@/lib/engine/addons/seat/free";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import * as O from "@/lib/engine/addons/seat/orders";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const po = companions.poolOrders;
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

async function setupRefreshPayableGain() {
  const s = await realWorld("user", PRICE);
  const { w, x, wallet, ctx } = s;
  const me = wallet.publicKey;
  const acc = await sitDown(s, 100n * U, 1n * U, true); // LONG 1 @ $100 on $100 deposit

  // Second trader goes SHORT 1 @ $100 so when price rises +20%, loser funds realizedPool ($20)!
  const loser = Keypair.generate(); w.fund(loser.publicKey);
  const loserAcc = Keypair.generate();
  w.send([
    ...po.newSeatIxs(x.keys, { wallet: loser.publicKey, portfolio: loserAcc.publicKey }),
    ...(await w.client.deposit({ portfolio: loserAcc.publicKey, depositor: loser.publicKey, sourceToken: w.tokenAccount(loser.publicKey, 100n * U), amount: 100n * U })),
  ], [loser, loserAcc]).must();
  const ls = (await po.readSeat(s.conn, x.keys, loser.publicKey))!;
  const lo = { seat: ls.address, seq: ls.seq, qty: 1n * U, worst: PRICE / 2n, buys: false, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n };
  const lb = po.orderMessage(lo);
  s.desk.fill({ order: lb.toString("base64"), sig: Buffer.from(nacl.sign.detached(lb, loser.secretKey)).toString("base64"), key: loser.publicKey.toBase58(), portfolio: loserAcc.publicKey.toBase58() });

  stepUserPrice(s, 120n * U);
  w.send([po.fresh(x.keys, loserAcc.publicKey)]).must();

  const view = (await readSeatView(ctx, x.keys, me))!;
  const lim = (await readLimitsInput(ctx, x.keys.cfg, acc)).input;
  const pf = view.core!.portfolio, mkt = view.core!.market, slot = view.slot!;
  const uiFree = freeOf(view.account, lim, view.core)!;
  const sdkFree = (await po.seatWithdrawable(s.conn, { pool: x.keys, portfolio: acc, address: view.address })).amount;
  return { s, w, x, wallet, ctx, acc, view, lim, pf, mkt, slot, uiFree, sdkFree };
}

describe.skipIf(!SDK)("aw-app-truth-1225-04: freeOf and planLeave disagree with certified SeatWithdraw", () => {
  it("REPRO A: stale oracle makes freeOf report >$0 while real SeatWithdraw fails (122)", async () => {
    const s = await realWorld("user", PRICE);
    const { w, x, wallet, ctx } = s;
    const acc = await sitDown(s, 100n * U, 1n * U, true);

    w.warp(w.market(x.market).maxStaleness + 10n);
    const view = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const lim = (await readLimitsInput(ctx, x.keys.cfg, acc)).input;
    const uiFree = freeOf(view.account, lim, view.core)!;
    const coreFree = withdrawable(view.core!.portfolio, new Map([[x.market.toBase58(), view.core!.market]]), view.slot!).amount;

    const dest = w.tokenAccount(wallet.publicKey, 0n);
    const r = w.send(
      O.seatWithdraw(x.keys, { wallet: wallet.publicKey, portfolio: acc, holds: true, dest, mint: w.mint.publicKey, vault: w.vault, tokenProgram: TOKEN_PROGRAM_ID, amount: uiFree || 1n * U }),
      [wallet],
    );
    let planMsg = "";
    try { await planLeave({ ctx, pool: x.keys, wallet: wallet.publicKey }); } catch (e) { planMsg = (e as Error).message; }

    console.log("REPRO-04A (stale oracle):", { uiFree: uiFree.toString(), coreFree: coreFree.toString(), chainOk: r.ok, chainCode: r.code, planMsg });
    expect(coreFree).toBe(0n);
    expect(r.ok).toBe(false);
    expect(r.code).toBe(122);
    expect(planMsg).toMatch(/price/);
    expect(uiFree).toBe(0n);
  }, 60_000);

  it("REPRO B: refresh-payable gain is withdrawable on chain, but freeOf & planLeave hide/block ~$20", async () => {
    const { w, x, wallet, ctx, acc, uiFree, sdkFree } = await setupRefreshPayableGain();
    const want = uiFree;

    let planErr = "";
    try { await planLeave({ ctx, pool: x.keys, wallet: wallet.publicKey, amount: want }); } catch (e) { planErr = (e as Error).message; }

    // Proof on certified risk_controller.so + percolator.so: SeatWithdraw SUCCEEDS for `want`!
    const dest = w.tokenAccount(wallet.publicKey, 0n);
    const r = w.send(
      O.seatWithdraw(x.keys, { wallet: wallet.publicKey, portfolio: acc, holds: true, dest, mint: w.mint.publicKey, vault: w.vault, tokenProgram: TOKEN_PROGRAM_ID, amount: want }),
      [wallet],
    );

    console.log("REPRO-04B (refresh-payable gain):", {
      uiFree: uiFree.toString(),
      sdkFree: sdkFree.toString(),
      want: want.toString(),
      chainOk: r.ok,
      planErr,
    });
    expect(r.ok).toBe(true);
    expect(planErr).toBe("");
    // all but the 1% of the margin that is kept for a price that moves on the way
    expect(uiFree <= sdkFree).toBe(true);
    expect(sdkFree - uiFree < 1n * U).toBe(true);
  }, 60_000);

  it("CONTROL (passes with fix): simulateRefresh-based capital matches chain in both stale & gain cases", async () => {
    const { w, x, view, lim, pf, mkt, slot, uiFree } = await setupRefreshPayableGain();
    const sim = simulateRefresh(pf, new Map([[x.market.toBase58(), mkt]]), slot);
    expect(sim.ok).toBe(true);
    const stay = (mustStay(lim, view.account.positions[0]!.size) * (10_000n + STAY_BPS) + 9_999n) / 10_000n;
    const fixedFree = sim.ok ? (sim.portfolio.capital + sim.portfolio.totalLockedMm > stay ? (sim.portfolio.capital < sim.portfolio.capital + sim.portfolio.totalLockedMm - stay ? sim.portfolio.capital : sim.portfolio.capital + sim.portfolio.totalLockedMm - stay) : 0n) : 0n;
    expect(fixedFree).toBe(uiFree);

    w.warp(mkt.maxStaleness + 10n);
    const staleFree = withdrawable(pf, new Map([[x.market.toBase58(), mkt]]), w.slot as bigint).amount;
    expect(staleFree).toBe(0n);
  }, 60_000);
});
