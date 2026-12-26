// @vitest-environment node
/** The controller of the launch (c38) fills a close by the pool at once, at any price of up to 150 slots, and the owner's own wish at one made 15 slots after it and at most 60 old.
 * "Finish the close" follows it: no press is refused that the program would fill, none is sent that it would not. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions, parsePortfolio } from "@percolator/lean";
import { planAskClose, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { ownWish, waitsNear } from "@/lib/engine/addons/seat/way-out";
import { CALLED_OFF, NO_NEW_PRICE, NOT_IN_TIME, closeSaid } from "@/lib/engine/addons/seat/words";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

/** a seat whose close was asked for by the pool, by its owner or first by the owner and then by the pool; a price `after` slots later (0: none), and then none for `age` slots */
async function scene(by: "pool" | "owner" | "both", age: bigint, after = 20n) {
  const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
  const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me }, acc = await sitDown(s, 500n * U, U / 10n), seat = po.deriveSeat(pool.program, pool.cfg, me)[0];
  if (by !== "pool") { const p = await planAskClose(base); expect((deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok).toBe(true); }
  if (by !== "owner") {
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b); s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat, portfolio: acc })]).must();
  }
  for (let i = 0n; i < after; i += 5n) s.w.tick(s.x, PRICE, 5n);
  s.w.warp(age); invalidateReads();
  return { s, base, seat: async () => (await po.readSeat(s.conn, pool, me))! };
}
const fills = async ({ s, base, seat }: Awaited<ReturnType<typeof scene>>) => {
  const p = await planSettleClose(base); expect((deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok).toBe(true); expect((await seat())?.asked ?? false).toBe(false);
};
describe.skipIf(!SDK)("which price finishes a close", () => {
  it("the pool's close goes at the price that stands, without waiting for a new one", async () => { await fills(await scene("pool", 1n, 0n)); }, 60_000);
  for (const age of [61n, 101n, 143n]) it(`the pool's close goes at a price of ${age} slots`, async () => {
    const x = await scene("pool", 0n, 5n); x.s.w.warp(age); invalidateReads(); const seat = await x.seat(); expect(x.s.w.slot as bigint).toBeLessThanOrEqual(seat.askSlot + po.PUSH_LIFE); await fills(x);
  }, 60_000);
  for (const by of ["pool", "owner", "both"] as const) it(`asked by ${by}, and the time of it is over: nothing is sent, not at a new price either`, async () => {
    const { s, base } = await scene(by, 153n, 0n); await expect(planSettleClose(base)).rejects.toThrow(NOT_IN_TIME); s.w.tick(s.x, PRICE); invalidateReads(); await expect(planSettleClose(base)).rejects.toThrow(NOT_IN_TIME);
  }, 60_000);
  it("the owner's own wish: not at a price made less than 15 slots after it; then up to 60 slots old", async () => {
    await expect(planSettleClose((await scene("owner", 1n, 10n)).base)).rejects.toThrow(NO_NEW_PRICE);
    await fills(await scene("owner", 59n)); await expect(planSettleClose((await scene("owner", 62n)).base)).rejects.toThrow(NO_NEW_PRICE);
  }, 90_000);
  it("the owner asked first and the pool closes too: it goes at once, and nothing says that it waits for a nearer price", async () => {
    const x = await scene("both", 1n, 0n), seat = await x.seat(); expect(seat).toMatchObject({ forced: true, asked: true }); expect(waitsNear(seat, x.s.w.slot as bigint)).toBe(false); await fills(x);
  }, 60_000);
  it("the pool is out of danger again when the close is finished: what is said is what the chain did (c38 fills it; a controller that calls it off is said as that)", async () => {
    const x = await scene("pool", 1n, 0n), { s, base } = x, b = s.w.data(base.pool.cfg); b.writeBigUInt64LE(0n, 392); s.w.setData(base.pool.cfg, base.pool.program, b); invalidateReads();
    const held = async () => { const a = s.w.data((await x.seat()).portfolio), leg = parsePortfolio(a).legs.find((l) => l.market.equals(base.pool.market)); return leg ? leg.rawBasis : 0n; };
    const seat = await x.seat(), was = await held(), pools = seat.forced && !ownWish(seat); expect(pools).toBe(true); expect(was).toBeGreaterThan(0n);
    await fills(x); const now = await held(); expect(closeSaid(was, { held: now, asked: false }, pools)).toEqual({ bad: false, text: now === 0n ? "Closed." : CALLED_OFF }); expect(now === 0n || now === was).toBe(true);
    process.stderr.write(`pool out of danger: ${now === 0n ? "filled" : "called off"}\n`);
  }, 60_000);
});
