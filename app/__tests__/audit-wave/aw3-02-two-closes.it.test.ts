// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions } from "@percolator/lean";
import { planAskClose, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { priceFrom, waitsNear, waysHere } from "@/lib/engine/addons/seat/way-out";
import { TOO_FAR, whyNotFilled } from "@/lib/engine/addons/seat/words";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;

afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw3-02: c34d priceFrom / waitsNear / ways disagree with controller when ownWish & forced coexist", () => {
  it("repro A: ownFirst expired ownSlot + alive pool forced close -> what planSettleClose builds is what the chain fills (c38: the pool's close, at the price that stands), and no refusal is told as TOO_FAR", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    const acc = await sitDown(s, 500n * U, U / 10n);
    const askP = await planAskClose(base);
    deliver(s.w, [s.wallet])(askP.instructions, askP.signers);
    const own = (await po.readSeat(s.conn, pool, me))!.ownSlot;

    // Post feed prices up to own + 110, then pool marks forced close at askSlot = own + 112 (no newer feed after askSlot)
    for (let i = 0; i < 22; i++) s.w.tick(s.x, PRICE, 5n);
    s.w.warp(2n);
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: acc })]).must();
    const seat = (await po.readSeat(s.conn, pool, me))!;

    // Advance past own + PUSH_LIFE (150) while pool's askSlot + PUSH_LIFE is alive and feed is still < 60 slots old
    s.w.warp(own + po.PUSH_LIFE + 5n - (s.w.slot as bigint));
    invalidateReads();
    const slot = s.w.slot as bigint;
    expect(slot).toBeGreaterThan(seat.ownSlot + po.PUSH_LIFE);
    expect(slot).toBeLessThanOrEqual(seat.askSlot + po.PUSH_LIFE);

    // priceFrom must use askSlot (pool's alive close), not expired ownSlot
    expect(priceFrom(seat, slot)).toBe(seat.askSlot);
    // the pool's own close goes at any price: a refusal now is not said to be a price that is too far away
    expect(waitsNear(seat, slot)).toBe(false); expect(waitsNear(seat, seat.ownSlot + po.PUSH_LIFE)).toBe(false); expect(whyNotFilled(new Error("custom program error (1052)"), waitsNear(seat, slot))).not.toBe(TOO_FAR);
    const p = await planSettleClose(base); expect((deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean }).ok).toBe(true); expect((await po.readSeat(s.conn, pool, me))!.asked).toBe(false);
  }, 60_000);

  it("repro B: poolFirst + late ownWish -> ways() must offer 'finish' once askSlot + FINISH_SLOTS is reached (since planSettleClose already fills)", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    const acc = await sitDown(s, 500n * U, U / 10n);
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: acc })]).must();
    for (let i = 0; i < 10; i++) s.w.tick(s.x, PRICE, 5n); // +50 slots
    invalidateReads();
    const askP = await planAskClose(base);
    deliver(s.w, [s.wallet])(askP.instructions, askP.signers);
    for (let i = 0; i < 3; i++) s.w.tick(s.x, PRICE, 5n); // +15 slots -> 65 slots after pool's close
    invalidateReads();
    const v = (await readSeatView(s.ctx, pool, me))!;
    const ways = waysHere(v, { address: s.x.market, coreState: s.w.market(s.x.market) }, s.w.slot as bigint);
    // Verify planSettleClose succeeds on-chain right now
    const p = await planSettleClose(base);
    const r = deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean };
    expect(r.ok).toBe(true);
    // Expected: ways offered "finish"
    expect(ways.steps).toContain("finish");
  }, 60_000);

  it("control: while ownFirst ownSlot is STILL alive, planSettleClose succeeds with feed price after ownSlot + PUSH_DELAY", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    const acc = await sitDown(s, 500n * U, U / 10n);
    const askP = await planAskClose(base);
    deliver(s.w, [s.wallet])(askP.instructions, askP.signers);
    const own = (await po.readSeat(s.conn, pool, me))!.ownSlot;
    for (let i = 0; i < 4; i++) s.w.tick(s.x, PRICE, 5n); // feed posted at own + 20
    s.w.warp(2n);
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: acc })]).must();
    invalidateReads();
    const seat = (await po.readSeat(s.conn, pool, me))!;
    expect(s.w.slot).toBeLessThanOrEqual(own + po.PUSH_LIFE);
    expect(priceFrom(seat, s.w.slot as bigint)).toBe(own);
    const p = await planSettleClose(base);
    const r = deliver(s.w, [s.wallet])(p.instructions, p.signers) as { ok: boolean };
    expect(r.ok).toBe(true);
  }, 60_000);
});
