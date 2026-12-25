// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { stillHolds } from "@/lib/engine/addons/seat/read";
import { planAskClose, planSettleClose } from "@/lib/engine/addons/seat/plans";
import { SDK, U, realWorld, sitDown } from "../engine/addons/real-world";

async function closedSeatFixture() {
  const s = await realWorld();
  const { w, x, wallet, desk, conn, ctx } = s;
  await sitDown(s, 1_000n * U, 10n * U);
  const po = companions.poolOrders;
  const [seatAddr] = po.deriveSeat(x.keys.program, x.keys.cfg, wallet.publicKey);
  const sObj = (await po.readSeat(conn, x.keys, wallet.publicKey))!;
  const before = await conn.getMultipleAccountsInfo([seatAddr, x.market, x.keys.cfg, x.keys.lpPortfolio, sObj.portfolio]);

  const askP = await planAskClose({ ctx, pool: x.keys, wallet: wallet.publicKey });
  w.send(askP.instructions, [wallet]).must();
  w.warp(20n);
  w.tick(x, desk.price);
  const settleP = await planSettleClose({ ctx, pool: x.keys, wallet: wallet.publicKey });
  w.send(settleP.instructions).must();
  const closeSlot = Number(w.slot);
  const after = await conn.getMultipleAccountsInfo([seatAddr, x.market, x.keys.cfg, x.keys.lpPortfolio, sObj.portfolio]);

  const cachedConn = Object.assign(Object.create(conn), {
    getMultipleAccountsInfoAndContext: async (keys: PublicKey[], cfg?: any) => {
      const minSlot = typeof cfg === "object" ? cfg?.minContextSlot : undefined;
      return minSlot && minSlot >= closeSlot
        ? { context: { slot: closeSlot }, value: after.slice(0, keys.length) }
        : { context: { slot: closeSlot - 5 }, value: before.slice(0, keys.length) };
    },
  });
  return { ctx, x, wallet, closeSlot, cachedConn };
}

describe.skipIf(!SDK)("F06: stillHolds reports 'position still open' after real close when getSignatureStatus returns null", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: when getSignatureStatus returns closeSlot, stillHolds passes minContextSlot and returns false (closed)", async () => {
    const { ctx, x, wallet, closeSlot, cachedConn } = await closedSeatFixture();
    const ctrlCtx = { ...ctx, conn: Object.assign(Object.create(cachedConn), { getSignatureStatus: async () => ({ value: { slot: closeSlot } }) }) };
    expect(await stillHolds(ctrlCtx, x.keys, wallet.publicKey, "settleSig")).toBe(false);
  }, 60_000);

  it("repro: when lagging RPC returns null for getSignatureStatus, stillHolds omits minContextSlot and falsely returns true", async () => {
    const { ctx, x, wallet, cachedConn } = await closedSeatFixture();
    const reproCtx = { ...ctx, conn: Object.assign(Object.create(cachedConn), { getSignatureStatus: async () => ({ value: null }) }) };
    // not known is said as not known: never "your position is still open"
    await expect(stillHolds(reproCtx, x.keys, wallet.publicKey, "settleSig")).rejects.toThrow(/could not be read/);
  }, 60_000);
});
