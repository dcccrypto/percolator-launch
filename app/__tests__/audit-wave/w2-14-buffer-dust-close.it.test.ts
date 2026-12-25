// @vitest-environment node
/**
 * Repro + Control for Idea #16 (real insurance_module.so):
 * `BufferPanel.tsx:41`: `if (s.worth === 0n)` hides Ask/Cancel/Take buttons and shows ONLY
 * `"Get the SOL back"` (`planBufferClose` -> `poolCloseIxs`).
 * Check on REAL `insurance_module.so`:
 *  (A) When a receipt has `s.worth === 0n` due to dust shares while `pool.totalAssets > 0` (buffer
 *      NOT wiped to zero, just integer division `shares * totalAssets / totalShares === 0`), OR
 *  (B) When the buffer IS wiped to zero (`totalAssets === 0`) and the receipt has NO pending request
 *      (Wait: does `poolCloseIxs` work without `request` or with `request`?).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MktOff, readStake } from "@percolator/lean";
import { planBufferAdd, planBufferAsk, planBufferClose, readBuffers } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function dustBufferFixture(wipePool: boolean) {
  const s = await realWorld();
  const { w, x } = s;
  const whale = Keypair.generate(), saver = Keypair.generate();
  w.fund(whale.publicKey); w.fund(saver.publicKey);
  const mint = s.ctx.lean.deployment.quoteMint;
  for (const who of [whale, saver]) {
    const ata = getAssociatedTokenAddressSync(mint, who.publicKey);
    const src = w.tokenAccount(who.publicKey, 10_000n * U);
    w.send([
      createAssociatedTokenAccountIdempotentInstruction(who.publicKey, ata, who.publicKey, mint),
      createTransferInstruction(src, ata, who.publicKey, 10_000n * U),
    ], [who]).must();
  }
  // Whale puts in 1,000 USDC, saver puts in 1 USDC (1_000_000 atoms)
  const p1 = await planBufferAdd(s.ctx, { market: x.market, owner: whale.publicKey, amount: 1_000n * U });
  w.send(p1.instructions, [whale, ...p1.signers]).must();
  const p2 = await planBufferAdd(s.ctx, { market: x.market, owner: saver.publicKey, amount: 1n * U });
  w.send(p2.instructions, [saver, ...p2.signers]).must();
  const receiptAddr = (await readBuffers(s.ctx, saver.publicKey))[0]!.address;

  if (wipePool) {
    // Buffer completely wiped to 0
    const d = w.data(x.market); d.writeBigUInt64LE(0n, (MktOff as any).buffer as number); w.setData(x.market, w.programs.percolator, d);
  } else {
    // Heavy loss leaves only 100 atoms ($0.0001) in the whole pool -> saver's ~0.1% share rounds down to worth === 0n,
    // while pool.totalAssets is STILL > 0n (100n)!
    const d = w.data(x.market); d.writeBigUInt64LE(100n, (MktOff as any).buffer as number); w.setData(x.market, w.programs.percolator, d);
  }
  invalidateReads();
  const poolKeys = { core: s.ctx.lean.deployment.programs.percolator, dex: x.keys.dex, insuranceModule: s.ctx.lean.deployment.programs.insuranceModule };
  const { stake } = await readStake(s.conn, poolKeys, receiptAddr);
  return { s, w, x, saver, receiptAddr, stake };
}

describe.skipIf(!SDK)("aw2-14: BufferPanel s.worth === 0n calls planBufferClose on real insurance_module.so", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: when buffer is truly wiped (totalAssets === 0), planBufferClose succeeds on real insurance_module.so", async () => {
    const { s, w, x, saver, receiptAddr, stake } = await dustBufferFixture(true);
    expect(stake.worth).toBe(0n);
    const closePlan = await planBufferClose(s.ctx, { receipt: receiptAddr, owner: saver.publicKey, dex: x.keys.dex });
    const res = w.send(closePlan.instructions, [saver]);
    console.log("CONTROL-14 (wiped buffer close):", { ok: res.ok, code: res.code, worth: stake.worth.toString() });
    expect(res.ok).toBe(true);
  }, 60_000);

  it("repro: when buffer has tiny remaining assets (100 atoms) so saver's share truncates to worth === 0n, BufferPanel shows ONLY 'Get the SOL back' (planBufferClose) — does insurance_module.so allow it?", async () => {
    const { s, w, x, saver, receiptAddr, stake } = await dustBufferFixture(false);
    expect(stake.receipt.shares).toBeGreaterThan(0n);
    expect(stake.worth).toBe(0n); // triggers BufferPanel.tsx:41 `if (s.worth === 0n)`!
    const closePlan = await planBufferClose(s.ctx, { receipt: receiptAddr, owner: saver.publicKey, dex: x.keys.dex });
    const res = w.send(closePlan.instructions, [saver]);
    console.log("REPRO-14 (dust worth=0 with totalAssets=100):", { ok: res.ok, code: res.code, worth: stake.worth.toString(), shares: stake.receipt.shares.toString() });
    expect(res.ok).toBe(true);
  }, 60_000);
});
