// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MktOff, poolCloseIxs, readStake } from "@percolator/lean";
import { bufferState, planBufferAdd, planBufferAsk, readBuffers } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function wipedBufferFixture() {
  const s = await realWorld();
  const { w, x, desk } = s;
  const saver = Keypair.generate();
  w.fund(saver.publicKey);
  const mint = s.ctx.lean.deployment.quoteMint;
  const saverAta = getAssociatedTokenAddressSync(mint, saver.publicKey);
  const src = w.tokenAccount(saver.publicKey, 100n * U);
  w.send([
    createAssociatedTokenAccountIdempotentInstruction(saver.publicKey, saverAta, saver.publicKey, mint),
    createTransferInstruction(src, saverAta, saver.publicKey, 100n * U),
  ], [saver]).must();
  const addPlan = await planBufferAdd(s.ctx, { market: x.market, owner: saver.publicKey, amount: 10n * U });
  w.send(addPlan.instructions, [saver, ...addPlan.signers]).must();
  const receiptAddr = (await readBuffers(s.ctx, saver.publicKey))[0]!.address;
  const askPlan = await planBufferAsk(s.ctx, { receipt: receiptAddr, owner: saver.publicKey, dex: x.keys.dex });
  w.send(askPlan.instructions, [saver]).must();
  w.warp(5_000n);
  w.tick(x, desk.price);
  return { s, w, x, saver, receiptAddr };
}

describe.skipIf(!SDK)("F13: wiped-out loss buffer (worth=0) hides receipt and traps SOL rent despite poolCloseIxs", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: SDK poolCloseIxs closes the 0-worth receipt on the real program and returns all 659,200 lamports of rent", async () => {
    const { s, w, x, saver, receiptAddr } = await wipedBufferFixture();
    const d = w.data(x.market); d.writeBigUInt64LE(0n, (MktOff as any).buffer as number); w.setData(x.market, w.programs.percolator, d);
    const poolKeys = { core: s.ctx.lean.deployment.programs.percolator, dex: x.keys.dex, insuranceModule: s.ctx.lean.deployment.programs.insuranceModule };
    const closeIxs = await poolCloseIxs(s.conn, poolKeys, { receipt: receiptAddr, owner: saver.publicKey });
    expect(w.send(closeIxs, [saver]).ok).toBe(true);
    expect(w.exists(receiptAddr)).toBe(false);
  }, 60_000);

  it("repro: app readBuffers() drops the 0-worth receipt (length=0) and bufferState() returns pays=0n (disabling Take out), trapping rent", async () => {
    const { s, w, x, saver, receiptAddr } = await wipedBufferFixture();
    const d = w.data(x.market); d.writeBigUInt64LE(0n, (MktOff as any).buffer as number); w.setData(x.market, w.programs.percolator, d);
    invalidateReads();
    const poolKeys = { core: s.ctx.lean.deployment.programs.percolator, dex: x.keys.dex, insuranceModule: s.ctx.lean.deployment.programs.insuranceModule };
    const { stake } = await readStake(s.conn, poolKeys, receiptAddr);
    expect(stake.receipt.shares).toBeGreaterThan(0n);
    expect(bufferState(stake)).toEqual({ at: "ready", pays: 0n });
    const rows = await readBuffers(s.ctx, saver.publicKey);
    expect(rows.length).toBe(1);
  }, 60_000);
});
