// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-07:
 * (A) `readSeats` (`lib/engine/addons/seat/read.ts:84`) omits `core` and `slot`, so any fill using a
 *     list-read `quickSeat` permanently loses `entryCost`/`funding` in `pnlParts` and breaks `afterFill`.
 * (B) `noteFill` (`lib/engine/addons/seat/entry.ts:69`) records `v.core.market` from `quickSeat` (up to 12 s
 *     old) instead of fill-time market state, fabricating fake `+$3.00` `priceMove` immediately after fill.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import { companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readSeats, readSeatView } from "@/lib/engine/addons/seat/read";
import { noteFill, seatBook, __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { afterFill } from "@/lib/engine/addons/seat/after-fill";
import { pnlParts } from "@/lib/engine/addons/seat/pnl";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";

const po = companions.poolOrders;
const PRICE = 100n * U;

function stepUserPrice(s: Awaited<ReturnType<typeof realWorld>>, target: bigint) {
  const { w, x, desk } = s;
  for (let i = 0; i < 80; i++) {
    const cur = w.market(x.market).markPrice;
    if (cur === target) break;
    const step = (cur * 80n) / 10_000n || 1n;
    const next = target > cur ? (cur + step > target ? target : cur + step) : (cur - step < target ? target : cur - step);
    w.warp(30n); w.post(x, next); w.crank(x); desk.price = next;
  }
}

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

async function fillOne(s: Awaited<ReturnType<typeof realWorld>>, acc: PublicKey, qty: bigint) {
  const { w, x, wallet, desk, conn } = s;
  const v = (await po.readSeat(conn, x.keys, wallet.publicKey))!;
  const o = { seat: v.address, seq: v.seq, qty, worst: desk.price * 2n, buys: true, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n };
  const bytes = po.orderMessage(o);
  const sig = Buffer.from(nacl.sign.detached(bytes, wallet.secretKey)).toString("base64");
  const r = desk.fill({ order: bytes.toString("base64"), sig, key: wallet.publicKey.toBase58(), portfolio: acc.toBase58() });
  const landed = desk.landed.at(-1)!;
  const ev = po.fillEvent(landed.logs)!;
  return { r, ev };
}

describe.skipIf(!SDK)("aw-app-truth-1225-07: readSeats omits core/slot and noteFill records stale quickSeat mark", () => {
  it("REPRO A: readSeats omits core & slot, breaking pnlParts & afterFill", async () => {
    const s = await realWorld("user", PRICE);
    const { x, wallet, ctx } = s;
    const acc = await sitDown(s, 200n * U, 0n, true);

    const byList = (await readSeats(ctx, [{ cfg: x.keys.cfg, market: x.market }], wallet.publicKey)).get(x.keys.cfg.toBase58())!;
    const { r, ev } = await fillOne(s, acc, 1n * U);
    expect(r.ok).toBe(true);

    noteFill(byList, { buys: true, qty: ev.qty, px: ev.px });
    const optimistic = afterFill(ctx, byList, true, { qty: ev.qty, px: ev.px });
    const freshAfter = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const parts = pnlParts(seatBook(freshAfter)!, freshAfter.core!.market, freshAfter.core!.market.markPrice, 0n, null);

    console.log("REPRO-07A (readSeats omits core/slot):", {
      hasCore: !!byList.core,
      hasSlot: byList.slot !== undefined,
      optimisticIsNull: optimistic === null,
      entryCost: parts?.entryCost?.toString() ?? null,
      funding: parts?.funding?.toString() ?? null,
    });

    expect(byList.core).toBeDefined();
    expect(byList.slot).toBeDefined();
    expect(optimistic).not.toBeNull();
    expect(parts?.entryCost).not.toBeNull();
    expect(parts?.funding).not.toBeNull();
  }, 60_000);

  it("REPRO B: noteFill with 5-12s old quickSeat fabricates +$3.00 priceMove right after fill", async () => {
    const s = await realWorld("user", PRICE);
    const { x, wallet, ctx } = s;
    const acc = await sitDown(s, 200n * U, 0n, true);

    const staleQuick = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    expect(staleQuick.core!.market.markPrice).toBe(100n * U);

    stepUserPrice(s, 103n * U);

    const { r, ev } = await fillOne(s, acc, 1n * U);
    expect(r.ok).toBe(true);

    noteFill(staleQuick, { buys: true, qty: ev.qty, px: ev.px }, undefined, staleQuick.at! + 5_000);
    const freshAfter = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const parts = pnlParts(seatBook(freshAfter)!, freshAfter.core!.market, freshAfter.core!.market.markPrice, 0n, null)!;

    console.log("REPRO-07B (stale quickSeat in noteFill):", {
      fillPx: ev.px.toString(),
      realMarkAtFill: freshAfter.core!.market.markPrice.toString(),
      uiPriceMove: parts.priceMove?.toString(),
      uiEntryCost: parts.entryCost?.toString(),
    });

    // Immediately after fill (0 real price movement), priceMove MUST be 0 (current code reports +$3.00!)
    // the price of the old read is not the one at the fill; the first read after the fill has that one
    expect(parts.priceMove).toBe(0n);
    expect(parts.entryCost).toBe(ev.px - 103n * U);
    expect(parts.net).toBe(103n * U - ev.px);
  }, 60_000);

  it("CONTROL (passes with fix): fresh fill-time market state yields exact priceMove=0 and real spread entryCost", async () => {
    const s = await realWorld("user", PRICE);
    const { x, wallet, ctx } = s;
    const acc = await sitDown(s, 200n * U, 0n, true);

    stepUserPrice(s, 103n * U);
    const freshBefore = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const { r, ev } = await fillOne(s, acc, 1n * U);
    expect(r.ok).toBe(true);

    noteFill(freshBefore, { buys: true, qty: ev.qty, px: ev.px });
    const freshAfter = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    const parts = pnlParts(seatBook(freshAfter)!, freshAfter.core!.market, freshAfter.core!.market.markPrice, 0n, null)!;
    expect(parts.priceMove).toBe(0n);
    expect(parts.entryCost).toBe(ev.px - 103n * U);
    expect(parts.funding).toBe(0n);
  }, 60_000);
});
