// @vitest-environment node
/** The controller of 26 Dec (c35, c36) fills a close by the pool at a price of up to 100 slots, the owner's own wish only at one of up to 60. "Finish the close" follows it: no press is refused that the program would fill, none is sent that it would not. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions } from "@percolator/lean";
import { planAskClose, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { NO_NEW_PRICE } from "@/lib/engine/addons/seat/words";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;
afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

/** a seat whose close was asked for by the pool or by its owner, a price 20 slots later, and then none for `age` slots */
async function scene(by: "pool" | "owner", age: bigint) {
  const s = await realWorld("user", PRICE); vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
  const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me }, acc = await sitDown(s, 500n * U, U / 10n), seat = po.deriveSeat(pool.program, pool.cfg, me)[0];
  if (by === "pool") {
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b); s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat, portfolio: acc })]).must();
  } else { const p = await planAskClose(base); expect((deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok).toBe(true); }
  for (let i = 0; i < 4; i++) s.w.tick(s.x, PRICE, 5n);
  s.w.warp(age); invalidateReads();
  return { s, base };
}
describe.skipIf(!SDK)("the age of a price that finishes a close", () => {
  for (const age of [59n, 61n, 80n, 99n]) it(`the pool's close goes at a price of ${age} slots`, async () => {
    const { s, base } = await scene("pool", age), p = await planSettleClose(base);
    expect((deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok).toBe(true);
    expect((await po.readSeat(s.conn, base.pool, base.wallet))?.asked ?? false).toBe(false);
  }, 60_000);
  it("older than that nothing is sent", async () => { const { base } = await scene("pool", 102n); await expect(planSettleClose(base)).rejects.toThrow(NO_NEW_PRICE); }, 60_000);
  it("the owner's own wish: 59 slots yes, 62 no", async () => {
    const a = await scene("owner", 59n), p = await planSettleClose(a.base); expect((deliver(a.s.w, [a.s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok).toBe(true);
    const b = await scene("owner", 62n); await expect(planSettleClose(b.base)).rejects.toThrow(NO_NEW_PRICE);
  }, 60_000);
});
