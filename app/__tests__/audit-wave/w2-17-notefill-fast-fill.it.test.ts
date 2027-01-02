// @vitest-environment node
/**
 * Repro + Control for Idea #19 (real programs):
 * `noteFill` (`lib/engine/addons/seat/entry.ts:68,73`) sets `MARK_AT_FILL_MS = 2_000` (2 s), while
 * `useSeat` polls the seat every 5 s and `quickSeat` (`live.ts:32`) reuses seats up to `QUICK_MS = 12_000`.
 * When a trader clicks Buy 3 s after the last 5 s poll (normal usage: 60% of clicks!) and the fast
 * fill confirms in ~0.9 s while `freshSeat()` returns either after the fill (`seq + 1 !== v.seq`) or
 * slightly later, `noteFill` discards `v.core.market` (`sent - v.at = 3_000 > 2_000`), permanently
 * dropping `entryCost` and `funding` from `pnlParts` even when `markPrice` did NOT move at all!
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import nacl from "tweetnacl";
import { companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { noteFill, seatBook, __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";

const po = companions.poolOrders;
const PRICE = 100n * U;

afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });

describe.skipIf(!SDK)("aw2-17: noteFill MARK_AT_FILL_MS=2s drops entryCost & funding on normal fast fills 2.5s after a 5s poll", () => {
  it("control: fast fill 1.5s after seat poll preserves entryCost & funding in pnlParts", async () => {
    const s = await realWorld("user", PRICE);
    const { w, x, wallet, desk, conn, ctx } = s;
    const acc = await sitDown(s, 200n * U, 0n, true);
    const polled = (await readSeatView(ctx, x.keys, wallet.publicKey))!;

    const v = (await po.readSeat(conn, x.keys, wallet.publicKey))!;
    const o = { seat: v.address, seq: v.seq, qty: 1n * U, worst: desk.price * 2n, buys: true, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n };
    const bytes = po.orderMessage(o);
    desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, wallet.secretKey)).toString("base64"), key: wallet.publicKey.toBase58(), portfolio: acc.toBase58() });
    const ev = po.fillEvent(desk.landed.at(-1)!.logs)!;

    noteFill(polled, { buys: true, qty: ev.qty, px: ev.px }, undefined, polled.at! + 1_500);
    const after = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const parts = pnlParts(seatBook(after)!, after.core!.market, after.core!.market.markPrice, 0n, null)!;
    expect(parts.entryCost).not.toBeNull();
    expect(parts.funding).not.toBeNull();
  }, 60_000);

  it("repro: fast fill 2.5s after normal 5s poll (mark unchanged!) drops entryCost & funding to null", async () => {
    const s = await realWorld("user", PRICE);
    const { w, x, wallet, desk, conn, ctx } = s;
    const acc = await sitDown(s, 200n * U, 0n, true);
    const polled = (await readSeatView(ctx, x.keys, wallet.publicKey))!;

    const v = (await po.readSeat(conn, x.keys, wallet.publicKey))!;
    const o = { seat: v.address, seq: v.seq, qty: 1n * U, worst: desk.price * 2n, buys: true, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n };
    const bytes = po.orderMessage(o);
    desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, wallet.secretKey)).toString("base64"), key: wallet.publicKey.toBase58(), portfolio: acc.toBase58() });
    const ev = po.fillEvent(desk.landed.at(-1)!.logs)!;

    // 2.5 s after the last 5 s seat poll (markPrice did not move at all)
    noteFill(polled, { buys: true, qty: ev.qty, px: ev.px }, undefined, polled.at! + 2_500);
    const after = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const parts = pnlParts(seatBook(after)!, after.core!.market, after.core!.market.markPrice, 0n, null)!;
    expect(parts.entryCost).not.toBeNull();
    expect(parts.funding).not.toBeNull();
  }, 60_000);
});
