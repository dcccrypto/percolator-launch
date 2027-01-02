// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { closedUnder, heldOf, lookBack, noteFill, wasCut, __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { feedProofOf, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;

afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw3-05: partial forced close (op 21 + op 16) notice is erased by LeanAppProvider's lookBack", () => {
  async function setupPartialForcedClose() {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, victim = s.wallet, rival = Keypair.generate();
    s.w.fund(rival.publicKey);
    // Victim opens 1.0 token long; rival opens 0.6 token short -> pool is only 0.4 short!
    const victimAcc = await sitDown(s, 500n * U, 1n * U, true);
    await sitDown({ ...s, wallet: rival }, 500n * U, 600_000n, false);
    const beforeView = (await readSeatView(s.ctx, pool, victim.publicKey))!;
    // Simulate browser having noted its own opening fill (seq 1, held 1.0 token)
    noteFill({ ...beforeView, seat: { ...beforeView.seat, seq: beforeView.seat.seq - 1n }, account: { ...beforeView.account, positions: [] } }, { buys: true, qty: 1n * U, px: PRICE });

    // Pool triggers forced close on victim: pool only holds 0.4 short, so op 16 partially closes 0.4 of victim's 1.0 long!
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);
    const [victimSeat] = po.deriveSeat(pool.program, pool.cfg, victim.publicKey);
    s.w.send([po.closeWinner(pool, { seat: victimSeat, portfolio: victimAcc })]).must();
    for (let i = 0; i < 4; i++) s.w.tick(s.x, PRICE, 5n);
    const proof = await feedProofOf(s.ctx, s.x.market);
    if (typeof proof !== "object") throw new Error("no proof");
    s.w.send([po.fresh(pool, victimAcc), po.fresh(pool, pool.lpPortfolio), po.settleClose(pool, { seat: victimSeat, portfolio: victimAcc, relayCfg: proof.relayCfg, price: proof.feed })]).must();
    invalidateReads();
    const afterView = (await readSeatView(s.ctx, pool, victim.publicKey))!;
    expect(heldOf(afterView)).toBe(600_000n); // 0.6 left (0.4 closed by pool!)
    return { s, pool, afterView };
  }

  it("repro: when user visits /markets or /portfolio first (LeanAppProvider runs lookBack), wasCut becomes false and useSeat never calls closedUnder", async () => {
    const { s, pool, afterView } = await setupPartialForcedClose();
    // LeanAppProvider runs useSeatEntries -> lookBack BEFORE user opens /trade/<market>
    const ok = await lookBack(s.conn, pool.program, afterView);
    expect(ok).toBe(true);
    // Now user navigates to /trade/<market> and useSeat checks (!positions.length || wasCut(view))
    const detected = wasCut(afterView);
    // Expected: wasCut STILL returns true so useSeat fetches closedUnder and shows the forced-close notice!
    expect(detected).toBe(true);
    expect(await closedUnder(s.conn, pool.program, afterView, pool.percolator)).toMatchObject({ forced: true, qty: 400_000n });
  }, 60_000);

  it("and a browser that has never seen this seat is told too", async () => {
    const { s, pool, afterView } = await setupPartialForcedClose(); __forgetEntriesForTest();
    expect(await lookBack(s.conn, pool.program, afterView)).toBe(true); expect(wasCut(afterView)).toBe(true);
  }, 60_000);

  it("control: if user was already on /trade before lookBack ran, wasCut returns true and closedUnder reports forced=true", async () => {
    const { s, pool, afterView } = await setupPartialForcedClose();
    expect(wasCut(afterView)).toBe(true);
    const u = await closedUnder(s.conn, pool.program, afterView, pool.percolator);
    expect(u).toMatchObject({ forced: true, qty: 400_000n });
  }, 60_000);
});
