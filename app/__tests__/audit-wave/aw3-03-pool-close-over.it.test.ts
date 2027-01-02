// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions } from "@percolator/lean";
import { planAskClose } from "@/lib/engine/addons/seat/plans";
import { seatOrder } from "@/lib/engine/addons/seat/flow";
import { mayFast, paysOut, poolAlive } from "@/lib/engine/addons/seat/way-out";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;

afterEach(() => { __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw3-03: expired pool forced close + alive ownWish -> fast reduceOnly order refused 1042 on chain, but seatOrder still sends it", () => {
  it("repro: after pool close expires while ownWish is alive, real c34d refuses op 14 with 1042 and seatOrder must refuse locally with 'asked' without sending", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    const acc = await sitDown(s, 500n * U, U / 10n);
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: acc })]).must();
    for (let i = 0; i < 12; i++) s.w.tick(s.x, PRICE, 5n); // +60 slots
    invalidateReads();
    const askP = await planAskClose(base);
    deliver(s.w, [s.wallet])(askP.instructions, askP.signers);
    let seat = (await po.readSeat(s.conn, pool, me))!;
    // Advance past askSlot + PUSH_LIFE while ownSlot + PUSH_LIFE is alive
    for (let i = 0n; (s.w.slot as bigint) <= seat.askSlot + po.PUSH_LIFE + 5n; i++) s.w.tick(s.x, PRICE, 5n);
    invalidateReads();
    seat = (await po.readSeat(s.conn, pool, me))!;
    const slot = s.w.slot as bigint;
    expect(seat.forced).toBe(true);
    expect(paysOut(seat, slot)).toBe(false);
    expect(mayFast(seat, slot)).toBe(false); expect(poolAlive(seat, slot)).toBe(false); // so no page offers a fast Close, and the ticket speaks of the owner's own close

    // 1. Prove real c34d controller refuses fast reduceOnly order with 1042
    const nacl = (await import("tweetnacl")).default;
    const o = { seat: seat.address, seq: seat.seq, qty: po.ALL, worst: PRICE / 2n, buys: false, reduceOnly: true, madeSlot: slot, lastSlot: slot + 40n };
    const bytes = po.orderMessage(o);
    const chainRes = s.desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, s.wallet.secretKey)).toString("base64"), key: me.toBase58(), portfolio: acc.toBase58() });
    expect(chainRes).toMatchObject({ ok: false, code: 1042 });

    // 2. Prove seatOrder STILL signs and calls lane.send instead of refusing locally!
    const sendSpy = vi.fn(async () => ({ kind: "refused" as const, why: "1042", text: "busy" }));
    const end = await seatOrder(
      { ctx: s.ctx, pool, wallet: me, lane: { slot: () => slot, send: sendSpy } as any, keys: { get: async () => ({ publicKey: me, sign: async (m: Uint8Array) => nacl.sign.detached(m, s.wallet.secretKey) }) } as any },
      { address: seat.address, seat, slot },
      { buys: false, qty: po.ALL, worst: PRICE / 2n, reduceOnly: true },
    );
    expect(sendSpy).not.toHaveBeenCalled();
    expect(end).toMatchObject({ kind: "refused", why: "asked" });
  }, 60_000);

  it("control: while pool forced close is still alive, real c34d fills the same fast reduceOnly order", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, me = s.wallet.publicKey, base = { ctx: s.ctx, pool, wallet: me };
    const acc = await sitDown(s, 500n * U, U / 10n);
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat: po.deriveSeat(pool.program, pool.cfg, me)[0], portfolio: acc })]).must();
    for (let i = 0; i < 4; i++) s.w.tick(s.x, PRICE, 5n);
    invalidateReads();
    const askP = await planAskClose(base);
    deliver(s.w, [s.wallet])(askP.instructions, askP.signers);
    const seat = (await po.readSeat(s.conn, pool, me))!;
    const slot = s.w.slot as bigint;
    expect(paysOut(seat, slot)).toBe(true);
    expect(mayFast(seat, slot)).toBe(true);

    const nacl = (await import("tweetnacl")).default;
    const o = { seat: seat.address, seq: seat.seq, qty: po.ALL, worst: PRICE / 2n, buys: false, reduceOnly: true, madeSlot: slot, lastSlot: slot + 40n };
    const bytes = po.orderMessage(o);
    const chainRes = s.desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, s.wallet.secretKey)).toString("base64"), key: me.toBase58(), portfolio: acc.toBase58() });
    expect(chainRes.ok).toBe(true);
  }, 60_000);
});
