// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { closedUnder, fillIn, lookBack, seatEntry, __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { feedProofOf, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld, sitDown } from "../engine/addons/real-world";

const PRICE = 100n * U + 37n, po = companions.poolOrders;

afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw3-01: stranger appends victim seat to op 21/16, spoofing closedUnder & breaking lookBack", () => {
  it("repro: stranger's op 21 + op 16 with victimSeat as trailing readonly account must NOT spoof forced close or break victim lookBack", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, victim = s.wallet, stranger = Keypair.generate();
    s.w.fund(stranger.publicKey);
    await sitDown(s, 500n * U, U / 10n);
    const strangerAcc = await sitDown({ ...s, wallet: stranger }, 500n * U, U / 10n);
    const [victimSeat] = po.deriveSeat(pool.program, pool.cfg, victim.publicKey);
    const [strangerSeat] = po.deriveSeat(pool.program, pool.cfg, stranger.publicKey);

    // Trigger closeWinners on pool (only stranger's seat is actually marked & settled)
    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);

    const ix21 = po.closeWinner(pool, { seat: strangerSeat, portfolio: strangerAcc });
    ix21.keys.push({ pubkey: victimSeat, isSigner: false, isWritable: false });
    s.w.send([ix21]).must();

    for (let i = 0; i < 4; i++) s.w.tick(s.x, PRICE, 5n);
    const proof = await feedProofOf(s.ctx, s.x.market);
    if (typeof proof !== "object") throw new Error("no proof");
    const ix16 = po.settleClose(pool, { seat: strangerSeat, portfolio: strangerAcc, relayCfg: proof.relayCfg, price: proof.feed });
    ix16.keys.push({ pubkey: victimSeat, isSigner: false, isWritable: false });
    s.w.send([po.fresh(pool, strangerAcc), po.fresh(pool, pool.lpPortfolio), ix16]).must();

    const victimView = (await readSeatView(s.ctx, pool, victim.publicKey))!;
    __forgetEntriesForTest();
    const closed = await closedUnder(s.conn, pool.program, victimView, pool.percolator);
    const reconstructed = await lookBack(s.conn, pool.program, victimView);
    const sigs = await s.conn.getSignaturesForAddress(victimSeat, { limit: 5 }, "confirmed");
    const newest = await fillIn(s.conn, sigs[0].signature, victimSeat, pool.program, victimView.seat.portfolio);

    // Expected: untouched victim seat has NO forced close, fillIn sees no `two`, and lookBack reconstructs entry price
    expect(closed).toBeNull();
    expect("two" in newest ? newest.two : undefined).toBeUndefined();
    expect(reconstructed).toBe(true);
    expect(seatEntry(victimView)).toBeGreaterThan(0n);
  }, 60_000);

  it("control: without trailing victimSeat, untouched victim seat has closedUnder=null and lookBack=true", async () => {
    const s = await realWorld("user", PRICE);
    vi.spyOn(Date, "now").mockImplementation(() => Number(s.w.time) * 1000);
    const pool = s.x.keys, victim = s.wallet, stranger = Keypair.generate();
    s.w.fund(stranger.publicKey);
    await sitDown(s, 500n * U, U / 10n);
    const strangerAcc = await sitDown({ ...s, wallet: stranger }, 500n * U, U / 10n);
    const [strangerSeat] = po.deriveSeat(pool.program, pool.cfg, stranger.publicKey);

    const b = s.w.data(pool.cfg); b.writeBigUInt64LE(20_000n * U, 392); s.w.setData(pool.cfg, pool.program, b);
    s.w.tick(s.x, PRICE);
    s.w.send([po.closeWinner(pool, { seat: strangerSeat, portfolio: strangerAcc })]).must();
    for (let i = 0; i < 4; i++) s.w.tick(s.x, PRICE, 5n);
    const proof = await feedProofOf(s.ctx, s.x.market);
    if (typeof proof !== "object") throw new Error("no proof");
    s.w.send([po.fresh(pool, strangerAcc), po.fresh(pool, pool.lpPortfolio), po.settleClose(pool, { seat: strangerSeat, portfolio: strangerAcc, relayCfg: proof.relayCfg, price: proof.feed })]).must();

    const victimView = (await readSeatView(s.ctx, pool, victim.publicKey))!;
    __forgetEntriesForTest();
    expect(await closedUnder(s.conn, pool.program, victimView, pool.percolator)).toBeNull();
    expect(await lookBack(s.conn, pool.program, victimView)).toBe(true);
    expect(seatEntry(victimView)).toBeGreaterThan(0n);
  }, 60_000);
});
