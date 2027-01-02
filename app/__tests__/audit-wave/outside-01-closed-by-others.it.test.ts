// @vitest-environment node
/** percolator-launch#3467 on the REAL programs: a person who was away finds an empty seat. The page says why when the pool closed it (op 21, filled by op 16) and when Core closed an account that owed more than it had (op 12, which names no seat). A close of one's own is no such news, whoever finished it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions, liquidatePortfolio } from "@percolator/lean";
import { closedUnder, lookBack, seatEntry, __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { planAskClose, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { underText } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
const PRICE = 100n * U, po = companions.poolOrders;
async function world() {
  const s = await realWorld("user", PRICE), { w, x, wallet, ctx } = s, me = wallet.publicKey, pool = x.keys, base = { ctx, pool, wallet: me }; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  const later = (n = 6, price = w.market(x.market).markPrice as bigint) => { for (let i = 0; i < n; i++) w.tick(x, price, 5n); invalidateReads(); };
  const go = async (plan: Promise<{ instructions: unknown[]; signers: unknown[] }>, by: Keypair[] = [wallet]) => { const p = await plan, r = deliver(w, by)(p.instructions, p.signers); invalidateReads(); if (!r.ok) throw new Error(`refused ${String(r.code)}`); };
  const view = async () => { invalidateReads(); return (await readSeatView(ctx, pool, me))!; }, why = async () => closedUnder(s.conn, pool.program, await view(), pool.percolator);
  /** the pool has lost a lot, and somebody marks the seat for it */
  const mark = (portfolio: unknown) => { const b = w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); w.setData(pool.cfg, pool.program, b); later(1); w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: portfolio as never })]).must(); };
  return { ...s, me, pool, base, later, go, view, why, mark };
}
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });
describe.skipIf(!SDK)("closed while the owner was away", () => {
  it("by the pool: with the size and the price, also when a stranger names the seat afterwards", async () => {
    const t = await world(), account = await sitDown(t, 500n * U, U / 10n); expect(await t.why()).toBeNull(); // control: still open, opened by an order
    t.mark(account); t.later(); await t.go(planSettleClose(t.base), []); expect((await t.view()).account.positions).toEqual([]);
    const c = (await t.why())!; expect(c).toMatchObject({ forced: true, broke: false, qty: U / 10n }); expect(c.px > 90n * U && c.px <= PRICE).toBe(true); expect(underText(c, null, 1n, "COIN")).toMatch(/^This market lost too much, so 0\.1 COIN of your position was closed at \$\S+, without a fee\. What is left is yours\.$/);
    t.w.send([po.fresh(t.pool, account)]); expect(await t.why()).toMatchObject({ forced: true });
  }, 120_000);
  it("not when the owner had asked for it: before the pool did, after it, or alone", async () => {
    for (const order of ["alone", "before", "after"]) {
      const t = await world(), account = await sitDown(t, 500n * U, U / 10n); if (order === "after") { t.mark(account); t.later(1); } await t.go(planAskClose(t.base)); if (order === "before") { t.later(1); t.mark(account); }
      t.later(); await t.go(planSettleClose(t.base), []); expect((await t.view()).account.positions, order).toEqual([]); expect(await t.why(), order).toBeNull();
    }
  }, 240_000);
  it("a part closed by the pool: said with its size, and what the rest was opened at is still found by looking back", async () => {
    const t = await world(), account = await sitDown(t, 500n * U, U), rival = Keypair.generate(); t.w.fund(rival.publicKey); await sitDown({ ...t, wallet: rival }, 500n * U, (U * 6n) / 10n, false); t.mark(account); t.later(); // the pool holds 0.4 of the 1
    await t.go(planSettleClose(t.base), []); const v = await t.view(), left = v.account.positions[0]?.size ?? 0n; expect(left > 0n && left < U, `${left}`).toBe(true);
    expect(await t.why()).toMatchObject({ forced: true, qty: U - left }); __forgetEntriesForTest(); expect(await lookBack(t.conn, t.pool.program, v)).toBe(true); expect(seatEntry(v)).toBeGreaterThan(PRICE); // it paid the spread
  }, 120_000);
  it("by Core, because it owed more than it had", async () => {
    const t = await world(); for (let i = 0; i < 6; i++) { t.later(24); t.w.send([companions.riskController.crank(t.w.addons.riskController, { cfg: t.pool.cfg, market: t.x.market, lpPortfolio: t.pool.lpPortfolio })]); }
    const account = await sitDown(t, 550n * U, 10n * U), market = () => t.w.market(t.x.market).markPrice as bigint; for (let i = 0; i < 300 && market() > 30n * U; i++) { t.w.warp(30n); t.w.post(t.x, (market() * 9_920n) / 10_000n); t.w.crank(t.x); }
    expect(await t.why()).toBeNull(); t.w.send([liquidatePortfolio(t.pool.percolator, { dex: t.pool.dex, portfolio: account, markets: [t.x.market] })]).must(); expect((await t.view()).account.positions).toEqual([]);
    const c = (await t.why())!; expect(c).toMatchObject({ broke: true }); expect(underText(c, null)).toMatch(/You owe nothing/);
  }, 240_000);
});
