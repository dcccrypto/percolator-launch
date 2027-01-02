// @vitest-environment node
/**
 * Repro & control for aw3-app-last-1226-10:
 * When a pool forced close (op 21) AND an owner's "Close all of it" wish (op 15) coexist,
 * after DROP_SLOTS (75 slots) while the pool's close is still alive (slot <= askSlot + PUSH_LIFE),
 * waysHere() offers "cancel". Clicking "Cancel the close" runs planDropClose (op 17), which
 * succeeds on real risk_controller.so (feda1b01) — dropping ONLY ownWish while keeping seat.forced
 * active on-chain! Yet useSeat.ts:244 unconditionally displays:
 *   "The close is cancelled. Your position is unchanged."
 * Control: when only ownWish is active (no forced close), DropClose clears seat.asked completely.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions } from "@percolator/lean";
import { planAskClose, planDropClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { ownWish, waysHere } from "@/lib/engine/addons/seat/way-out";
import { __forgetEntriesForTest, heldOf } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";
import { droppedText } from "@/lib/engine/addons/seat/words";

const PRICE = 100n * U + 37n, po = companions.poolOrders;

afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw3-10: dropClose says 'The close is cancelled' while pool forced close remains active on-chain", () => {
  it("REPRO: DropClose while forced+ownWish coexist leaves seat.asked & seat.forced active on real feda1b01, contradicting useSeat.ts:244", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    const acc = await sitDown(s, 500n * U, U / 10n);

    // Enable closeWinners mode and force close (op 21) at askSlot
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: acc })]).must();
    s.w.warp(10n);
    invalidateReads();

    // Owner asks "Close all of it" (op 15) 10 slots later
    const askPlan = await planAskClose(base);
    expect((deliver(s.w, [s.wallet])(askPlan.instructions, askPlan.signers) as { ok: boolean }).ok).toBe(true);
    // Advance 80 slots (32s > DROP_AFTER=20s, age=80 > DROP_SLOTS=75, while askSlot+90 <= askSlot+PUSH_LIFE=150)
    s.w.warp(80n);
    invalidateReads();

    const before = (await readSeatView(s.ctx, pool, me))!;
    expect(before.seat.forced).toBe(true);
    expect(ownWish(before.seat)).toBe(true);
    expect(waysHere(before, { address: s.x.market, coreState: s.w.market(s.x.market) }, s.w.slot as bigint).steps).toContain("cancel");

    // Execute planDropClose (op 17) on real feda1b01
    const dropPlan = await planDropClose(base);
    expect((deliver(s.w, [s.wallet])(dropPlan.instructions, dropPlan.signers) as { ok: boolean }).ok).toBe(true);
    invalidateReads();

    // Real on-chain state after DropClose: ownWish is gone, BUT pool's forced close is STILL ACTIVE!
    const after = (await readSeatView(s.ctx, pool, me))!;
    expect(ownWish(after.seat)).toBe(false);
    expect(after.seat.asked).toBe(true);
    expect(after.seat.forced).toBe(true);

    // and the page says that, from what the chain shows after the transaction
    expect(droppedText({ held: heldOf(after), asked: after.seat.asked })).toMatch(/The market's own close still stands/);
  }, 60_000);

  it("CONTROL: when only ownWish is active (no forced close), DropClose clears seat.asked completely", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    await sitDown(s, 500n * U, U / 10n);
    const askPlan = await planAskClose(base);
    expect((deliver(s.w, [s.wallet])(askPlan.instructions, askPlan.signers) as { ok: boolean }).ok).toBe(true);
    s.w.warp(80n);
    invalidateReads();

    const dropPlan = await planDropClose(base);
    expect((deliver(s.w, [s.wallet])(dropPlan.instructions, dropPlan.signers) as { ok: boolean }).ok).toBe(true);
    invalidateReads();

    const after = (await readSeatView(s.ctx, pool, me))!;
    expect(after.seat.asked).toBe(false);
    expect(after.seat.forced).toBe(false);
    expect(droppedText({ held: heldOf(after), asked: after.seat.asked })).toBe("The close is cancelled. Your position is unchanged.");
  }, 60_000);
});
