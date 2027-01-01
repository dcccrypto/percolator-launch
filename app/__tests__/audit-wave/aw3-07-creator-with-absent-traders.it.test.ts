// @vitest-environment node
/**
 * A market that ends with nobody who looks after it, and traders who lost and never came back. Their dead positions kept part of the creator's money in (1029) and the gain unpaid, and only the
 * traders' own page could take such a position away. Now the creator's withdrawal does it: whatever stands in the box after "Full balance" is what the program pays.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { STATUS, companions, startWindDown } from "@percolator/lean";
import { lockLine, lpWays, planLpWithdraw, planSettleOthers, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { holdsLiquidity, readMarketItems } from "@/lib/engine/addons/views/read";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "../engine/addons/real-world";

poolsFromBeforeTheLock();

const { riskController: RC } = companions;
const PRICE = 100n * U;

/** a market whose price went from 100 to `to`, then stopped for good; one trader for each of `seats` */
async function ended(to: bigint, seats: { deposit: bigint; qty: bigint; long?: boolean }[]) {
  const s = await realWorld("user", PRICE), { w, x, desk } = s;
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market), them = [];
  for (const [i, a] of seats.entries()) { const wallet = i ? Keypair.generate() : s.wallet; if (i) w.fund(wallet.publicKey); them.push({ wallet, account: await sitDown({ ...s, wallet }, a.deposit, a.qty, a.long ?? true) }); }
  for (let i = 0; i < 300 && market().markPrice !== to; i++) {
    const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = to > cur ? (cur + step > to ? to : cur + step) : cur - step < to ? to : cur - step;
    w.warp(30n); w.post(x, next); w.crank(x); desk.price = next;
  }
  w.warp((market().maxStaleness as bigint) + 10n); w.send([startWindDown(w.programs.percolator, { market: x.market })]).must(); invalidateReads();
  const me = { cfgAddress: x.keys.cfg, wallet: x.creator.publicKey };
  const read = async () => { invalidateReads(); return readLiquidity(s.ctx, me); };
  const take = async (amount: bigint) => { const st = await read(), plan = await planLpWithdraw(s.ctx, { owner: me.wallet, st, amount }); refuseEnd(plan); return deliver(w, [x.creator])(plan.instructions, plan.signers) as { ok: boolean; code: unknown }; };
  const settle = async () => deliver(w, [x.creator])((await planSettleOthers(s.ctx, me)).instructions, []) as { ok: boolean; code: unknown };
  const holds = async () => { invalidateReads(); return holdsLiquidity((await readMarketItems(s.ctx, me.wallet)).find((m) => m.address.equals(x.market))!); };
  return { ...s, market, them, read, take, settle, holds };
}
/** "Full balance", then "Withdraw": all of it comes out, not one atom more was there, and the page lists nothing of it any more */
async function all(t: Awaited<ReturnType<typeof ended>>) {
  const st = await t.read(), b = st.book!; expect(b.pendingPnl).toBe(0n);
  expect((await t.take(b.capital + 1n)).ok).toBe(false); expect(await t.take(b.capital)).toMatchObject({ ok: true });
  const left = t.w.portfolio(t.x.keys.lpPortfolio); expect(left.capital + left.totalLockedMm).toBe(0n); expect(left.legs).toHaveLength(0); expect(await t.holds()).toBe(false);
  return b.capital;
}

afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw3-07: the creator's money in a market that ended with traders who never came back", () => {
  it("one who owes more than they had: everything comes out in one press, with the gain", async () => {
    const t = await ended(30n * U, [{ deposit: 550n * U, qty: 20n * U }]), before = t.w.portfolio(t.x.keys.lpPortfolio).capital as bigint, st = await t.read();
    expect(st).toMatchObject({ settles: 1, left: 0, by: null }); expect(await all(t)).toBeGreaterThan(before); expect(t.market().status).toBe(STATUS.RESOLVED);
  }, 60_000);
  it("one who lost and is not broke: the same, and what is left to them stays theirs", async () => {
    const t = await ended(85n * U, [{ deposit: 1_000n * U, qty: 20n * U }]); await all(t);
    const theirs = t.w.portfolio(t.them[0]!.account); expect(theirs.legs.every((l) => l.rawBasis === 0n)).toBe(true); expect(theirs.capital).toBeGreaterThan(600n * U);
  }, 60_000);
  it("a trader who won: the creator takes out what is left after the loss, and the trader's gain stays in the market for them", async () => {
    const t = await ended(110n * U, [{ deposit: 1_000n * U, qty: 20n * U }]), out = await all(t); expect(out).toBeLessThan(50_000n * U); expect(out).toBeGreaterThan(49_700n * U); // 50,000 went in, 200 of it was lost to the trader
    const theirs = t.w.portfolio(t.them[0]!.account); expect(theirs.legs.some((l) => l.posPnl > 0n) || theirs.capital > 1_000n * U).toBe(true);
  }, 60_000);
  it("more of them than one withdrawal can settle: they are settled first, and the page says so; then all of it", async () => {
    const t = await ended(85n * U, Array.from({ length: 7 }, () => ({ deposit: 500n * U, qty: 3n * U }))), st = await t.read();
    expect(st).toMatchObject({ settles: 5, left: 2 }); expect(lpWays(st)).toEqual(["settle"]); expect(lockLine(st)).toMatch(/cover for 7 positions that others left open\. Settle them first, up to 10 at a time/);
    expect(await t.settle()).toMatchObject({ ok: true }); const now = await t.read(); expect(now).toMatchObject({ settles: 0, left: 0 }); expect(lpWays(now)).toEqual(["withdraw"]); await all(t);
  }, 90_000);
  it("the list of the others cannot be read: what is free goes out without it", async () => {
    const t = await ended(85n * U, [{ deposit: 1_000n * U, qty: 20n * U }]); vi.spyOn(t.conn, "getProgramAccounts").mockRejectedValue(new Error("429"));
    const st = await t.read(); expect(st).toMatchObject({ by: "unread", settles: 0 }); expect(lockLine(st)).toMatch(/could be read/); expect(await t.take(100n * U)).toMatchObject({ ok: true });
  }, 60_000);
});
