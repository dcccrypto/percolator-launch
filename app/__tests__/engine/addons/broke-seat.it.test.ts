// @vitest-environment node
/**
 * Accounts that owe more than they have, and gains that lie beside the capital, on the REAL programs and through the app's own plans. Core refreshes no broke account (107), so in a market that
 * is ending every way out behind a refresh was shut: the holder's own, and that of everybody who waits for the market to be emptied. Runs like way-out-walk.it.test.ts (LEAN_SDK, LEAN_ELF_DIR, ...).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { STATUS, clearDeadLeg, companions, refreshPortfolio, resolveMarket, startWindDown } from "@percolator/lean";
import { planAskClose, planClear, planEnd, planLeave, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { OWES_MORE } from "@/lib/engine/addons/seat/words";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { waysHere } from "@/lib/engine/addons/seat/way-out";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest, planRcExit, readLimitsInput } from "@/lib/engine/addons/views/rc";
import { planLpWithdraw, readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { holdsLiquidity, readMarketItems } from "@/lib/engine/addons/views/read";
import { refuseEnd } from "@/lib/engine/send";
import { invalidateReads } from "@/lib/engine/poll";
import type { EnginePlan } from "@/lib/engine/types";
import { SDK, U, deliver, realWorld, sitDown, poolsFromBeforeTheLock } from "./real-world";

poolsFromBeforeTheLock();

const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U, OP = { refresh: 10, liquidate: 12, clear: 13, end: 14 };
async function world() {
  const s = await realWorld("user", PRICE), { w, x, desk, ctx, wallet } = s, me = wallet.publicKey, base = { ctx, pool: x.keys, wallet: me };
  // the pool's leverage limit has to climb before it takes positions of this size
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  const market = () => w.market(x.market), core = w.programs.percolator;
  const to = (target: bigint) => { for (let i = 0; i < 300 && market().markPrice !== target; i++) { const cur = market().markPrice as bigint, step = (cur * 80n) / 10_000n || 1n, next = target > cur ? (cur + step > target ? target : cur + step) : cur - step < target ? target : cur - step; w.warp(30n); w.post(x, next); w.crank(x); desk.price = next; } };
  const stale = () => { w.warp((market().maxStaleness as bigint) + 10n); invalidateReads(); }, end = () => { stale(); w.send([startWindDown(core, { market: x.market })]).must(); invalidateReads(); };
  /** as the app sends it: its guard first, then the programs */
  const go = async <P extends EnginePlan>(plan: Promise<P>, by: Keypair = wallet): Promise<P> => { const p = await plan; refuseEnd(p); const r = deliver(w, [by])(p.instructions, p.signers) as { ok: boolean; code: unknown }; invalidateReads(); if (!r.ok) throw new Error(`refused ${r.code}`); return p; };
  const out = (portfolio: unknown) => [refreshPortfolio(core, { dex: x.keys.dex, portfolio: portfolio as never, markets: [x.market] }), clearDeadLeg(core, { market: x.market, portfolio: portfolio as never })];
  const view = async () => (await readSeatView(ctx, x.keys, me))!, seated = () => w.exists(PO.deriveSeat(x.keys.program, x.keys.cfg, me)[0]) as boolean;
  const ways = async () => waysHere(await view(), { address: x.market, coreState: market() }, w.slot), ops = (p: EnginePlan) => p.instructions.filter((i) => i.programId.equals(core)).map((i) => i.data[0]);
  return { ...s, me, base, core, market, to, stale, end, go, out, view, seated, ways, ops };
}
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("a seat that owes more than it has", () => {
  it("in a market that is ending: the position goes, and then the account with its rent", async () => {
    const t = await world(); await sitDown(t, 550n * U, 10n * U); t.to(30n * U); t.end();
    expect((await t.view()).account.equity).toBeLessThan(0n); expect((await t.ways()).steps).toContain("clear");
    const p = await t.go(planClear(t.base)); expect(t.ops(p)).toEqual([OP.liquidate]); expect(t.market().activeLegs).toBe(1n);
    expect((await t.go(planLeave(t.base))).closes).toBe(true); expect(t.seated()).toBe(false);
  }, 60_000);
  it("in a market that lost its price: 'End the market and leave' does both", async () => {
    const t = await world(); await sitDown(t, 550n * U, 10n * U); t.to(30n * U); t.stale();
    const p = await t.go(planEnd(t.base)); expect(t.ops(p)).toEqual([OP.end, OP.liquidate]); expect(t.market().status).toBe(STATUS.WINDDOWN);
    await t.go(planLeave(t.base)); expect(t.seated()).toBe(false);
  }, 60_000);
  it("one that can pay is refreshed and cleared as before", async () => {
    const t = await world(); await sitDown(t, 550n * U, 10n * U); t.to(60n * U); t.end();
    expect(t.ops(await t.go(planClear(t.base)))).toEqual([OP.refresh, OP.clear]); const p = await t.go(planLeave(t.base)); expect(p.amount).toBeGreaterThan(130n * U); expect(t.seated()).toBe(false);
  }, 60_000);
  it("no plan sends the step while the market trades: the buffer could be emptied by it, which ends the market", async () => {
    const t = await world(), account = await sitDown(t, 550n * U, 10n * U); t.to(30n * U); invalidateReads();
    const p = await planRcExit(t.ctx, { owner: t.me, account, cfgAddress: t.x.keys.cfg }).catch(() => null); expect(p ? t.ops(p) : []).not.toContain(OP.liquidate);
  }, 60_000);
  it("'Finish the close' while the market trades: the page says that the money is gone and not that the pool has no room, and sends nothing. With money left it goes out", async () => {
    const t = await world(); await sitDown(t, 550n * U, 10n * U); await t.go(planAskClose(t.base)); const wait = () => { for (let i = 0; i < 5; i++) { t.w.warp(5n); t.w.post(t.x, t.market().markPrice); t.w.crank(t.x); } invalidateReads(); };
    t.to(60n * U); await t.go(planAskClose(t.base)); wait(); const p = await planSettleClose(t.base); expect(p.instructions.length).toBeGreaterThan(1); // control: a loss, and money left
    t.to(30n * U); await t.go(planAskClose(t.base)); wait(); await expect(planSettleClose(t.base)).rejects.toThrow(OWES_MORE);
    expect(t.w.send(p.instructions)).toMatchObject({ ok: false, code: 107 }); // what the program says to it
  }, 60_000);
  it("somebody else's does not keep a winner's money in a market that is ending", async () => {
    const t = await world(), rival = Keypair.generate(); t.w.fund(rival.publicKey); await sitDown({ ...t, wallet: rival }, 550n * U, 10n * U); await sitDown(t, 550n * U, 9n * U, false); t.to(30n * U); t.end();
    await t.go(planClear(t.base)); expect((await t.ways()).wait).toBe("gain"); let got = 0n;
    for (let i = 0; i < 3 && t.seated(); i++) got += (await t.go(planLeave(t.base))).amount;
    expect(t.seated()).toBe(false); expect(t.market().status).toBe(STATUS.RESOLVED); expect(got).toBeGreaterThan(500n * U);
  }, 60_000);
});
describe.skipIf(!SDK)("what is done for others in front of a withdrawal never holds the person's own money", () => {
  it("steps the chain would not take are left out, and an amount that is there goes without any", async () => {
    const t = await world(), rival = Keypair.generate(); t.w.fund(rival.publicKey); await sitDown({ ...t, wallet: rival }, 550n * U, 10n * U); await sitDown(t, 550n * U, 9n * U, false); t.to(30n * U); t.end(); await t.go(planClear(t.base));
    const own = (await t.view()).account.capital, sim = vi.spyOn(t.ctx.conn, "simulateTransaction").mockResolvedValue({ value: { err: "refused" } } as never);
    const typed = await t.go(planLeave({ ...t.base, amount: 100n * U })); expect(sim).not.toHaveBeenCalled(); expect(typed).toMatchObject({ amount: 100n * U, helped: false }); expect(t.ops(typed)).not.toContain(OP.liquidate);
    const p = await t.go(planLeave(t.base)); expect(sim).toHaveBeenCalledOnce(); expect(p).toMatchObject({ amount: own - 100n * U, closes: false, helped: false }); expect(t.ops(p)).not.toContain(OP.liquidate);
    sim.mockResolvedValue({ value: { err: null } } as never); const rest = await t.go(planLeave(t.base)); expect(t.ops(rest)).toContain(OP.liquidate); expect(rest.helped).toBe(true);
  }, 60_000);
});
describe.skipIf(!SDK)("a gain that lies beside the capital", () => {
  it("of a seat, once the market is settled: it is free, nothing is said to be waited for, and it can be typed", async () => {
    const t = await world(), account = await sitDown(t, 600n * U, 10n * U); t.to(140n * U); t.end(); await t.go(planClear(t.base));
    t.w.send([...t.out(t.x.keys.lpPortfolio), resolveMarket(t.core, { market: t.x.market })]).must(); invalidateReads();
    const v = await t.view(), all = (await planLeave(t.base)).amount, free = freeOf(v.account, (await readLimitsInput(t.ctx, t.x.keys.cfg, account)).input, v.core)!;
    expect(all).toBeGreaterThan(v.account.capital + 390n * U); expect(free).toBe(all); expect((await t.ways())).toEqual({ steps: ["take"], wait: null });
    expect((await t.go(planLeave({ ...t.base, amount: free }))).amount).toBe(free);
  }, 60_000);
  for (const resolved of [false, true]) it(`of the pool, whose capital is out already, in a market that ${resolved ? "is settled" : "is ending"}: its owner still finds it`, async () => {
    const t = await world(), account = await sitDown(t, 1_000n * U, 20n * U); t.to(85n * U); t.end(); t.w.send([...t.out(account), ...t.out(t.x.keys.lpPortfolio)]).must(); invalidateReads();
    const a = { cfgAddress: t.x.keys.cfg, wallet: t.x.creator.publicKey }, st = await readLiquidity(t.ctx, a), mine = async () => (await readMarketItems(t.ctx, a.wallet)).find((m) => m.address.equals(t.x.market))!;
    await t.go(planLpWithdraw(t.ctx, { owner: a.wallet, st: { ...st, steps: [] }, amount: t.w.portfolio(t.x.keys.lpPortfolio).capital }), t.x.creator);
    if (resolved) t.w.send([resolveMarket(t.core, { market: t.x.market })]).must(); invalidateReads();
    expect(t.w.portfolio(t.x.keys.lpPortfolio).capital).toBe(0n); expect(holdsLiquidity(await mine())).toBe(true);
    const now = await readLiquidity(t.ctx, a); expect(now.book!.capital).toBe(300n * U); await t.go(planLpWithdraw(t.ctx, { owner: a.wallet, st: now, amount: 300n * U }), t.x.creator); expect(holdsLiquidity(await mine())).toBe(false);
  }, 60_000);
});
