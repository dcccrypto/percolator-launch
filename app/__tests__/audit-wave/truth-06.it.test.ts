// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-06:
 * `SeatTicket.tsx:82` passes the full order size `q` (closing + reopening leg) to
 * `capLine({ capUsd }, dear, users > sideOi - q ? users : sideOi - q, q)` on a position flip,
 * falsely blocking valid flips that certified `risk_controller.so` `FillOrder` accepts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import nacl from "tweetnacl";
import { companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { readLimitsInput, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { capLeft } from "@/lib/engine/addons/views/limits";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const po = companions.poolOrders;
const PRICE = 100n * U;

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

async function setupFlipUnderCap() {
  const s = await realWorld("user", PRICE);
  const { w, x, wallet, desk, ctx, conn } = s;
  // Hold LONG 8.0 contracts ($800 notional) with $1,000 collateral; capUsd = $1,000
  const acc = await sitDown(s, 1_000n * U, 8n * U, true);
  const before = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
  const held = before.account.positions[0]!.size; // +8_000_000n
  expect(held).toBe(8n * U);

  const lim = (await readLimitsInput(ctx, x.keys.cfg, acc)).input;
  const lv = limitsView(lim);
  const capUsd = 1_000n * U;
  const mark = lim.market.markPrice;
  const flipQty = 12n * U; // LONG 8 -> SHORT 4 ($400 <= $1,000 cap)
  return { s, w, x, wallet, desk, ctx, conn, acc, held, lim, lv, capUsd, mark, flipQty };
}

describe.skipIf(!SDK)("aw-app-truth-1225-06: the token's limit and an order that turns a position round", () => {
  it("long 8 to short 4 under a limit of $1,000 fills, and the page counts it so", async () => {
    const { w, x, wallet, desk, ctx, conn, acc, lim, capUsd, flipQty } = await setupFlipUnderCap();

    // the count that the box, its slider and its offer stop at (buys = false); it closes 8 first, and only what opens counts
    const left = capLeft({ ...lim, capUsd }, false, 8n * U)!;

    // Real certified risk_controller.so FillOrder ACCEPTS the exact same flip!
    const v = (await po.readSeat(conn, x.keys, wallet.publicKey))!;
    const o = { seat: v.address, seq: v.seq, qty: flipQty, worst: 95n * U, buys: false, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n };
    const bytes = po.orderMessage(o);
    const sig = Buffer.from(nacl.sign.detached(bytes, wallet.secretKey)).toString("base64");
    const fill = desk.fill({ order: bytes.toString("base64"), sig, key: wallet.publicKey.toBase58(), portfolio: acc.toBase58() });

    const after = (await readSeatView(ctx, x.keys, wallet.publicKey))!;
    console.log("REPRO-06:", {
      left,
      realFillOk: fill.ok,
      afterSide: after.account.positions[0]?.side,
      afterSize: after.account.positions[0]?.size.toString(),
    });

    expect(fill.ok).toBe(true);
    expect(after.account.positions[0]?.side).toBe("short");
    expect(after.account.positions[0]?.size).toBe(4n * U);
    expect(left).toBeGreaterThanOrEqual(flipQty - 8n * U);
  }, 60_000);

  it("CONTROL (passes with fix): passing added = q - turns (4 units) allows $400 flip and still blocks $1,100 flip", async () => {
    const { held, lim, capUsd, flipQty } = await setupFlipUnderCap();
    const check = (q: bigint) => (q > held ? q - held : 0n) <= capLeft({ ...lim, capUsd }, false, q < held ? q : held)!;
    // Valid flip to SHORT 4 ($400 <= $1,000 cap): allowed
    expect(check(flipQty)).toBe(true);
    // Invalid flip to SHORT 11 ($1,100 > $1,000 cap): still blocked!
    expect(check(19n * U)).toBe(false);
  }, 60_000);
});
