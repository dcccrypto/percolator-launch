// @vitest-environment node
/** The ways out of a loss buffer on the REAL programs, by the page's own plans: what a staker is shown and paid is what the programs give (needs the SDK's checkout and the program files, see way-out-walk.it.test.ts). */
import { describe, expect, it, vi } from "vitest";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { MktOff, STATUS, poolRequestIxs, resolveMarket, startWindDown } from "@percolator/lean";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, readBuffers } from "@/lib/engine/addons/buffer";
import { planPayoutFirst } from "@/lib/engine/addons/launcher/earnings";
import { PROGRAM_LOADER } from "@/lib/engine/addons/views/programs-now";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, realWorld } from "./real-world";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
async function staked() {
  const s = await realWorld("user"), { w, x, wallet, ctx, conn } = s, owner = wallet.publicKey;
  vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  // the programs on this chain are the update's: the launcher's account is not the old one's length
  Object.assign(conn, { _rpcRequest: async () => ({ result: { value: { owner: PROGRAM_LOADER.toBase58(), space: 90_000 } } }) });
  const { mint } = await ctx.lean.client.vaultAccounts(), ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, 300n * U);
  w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, 300n * U)], [wallet]).must();
  const send = (p: { instructions: TransactionInstruction[]; signers: unknown[] }) => deliver(w, [wallet])(p.instructions, p.signers);
  const read = async () => { invalidateReads(); forgetScans(); return (await readBuffers(ctx, owner))[0]!; };
  const purse = () => (w.data(ata) as Buffer).readBigUInt64LE(64);
  /** fees of traders that wait in the market (and the money for them in the dex's vault), and what losses leave of the buffer */
  const set = (o: { fees?: bigint; buffer?: bigint }) => {
    const d = w.data(x.market) as Buffer, v = w.data(w.vault) as Buffer;
    for (const [off, to] of [[MktOff.rewardAccrued, o.fees], [MktOff.buffer, o.buffer]] as const) if (to !== undefined) { v.writeBigUInt64LE(v.readBigUInt64LE(64) + to - d.readBigUInt64LE(off), 64); d.writeBigUInt64LE(to, off); }
    w.setData(x.market, w.programs.percolator, d); w.setData(w.vault, TOKEN_PROGRAM_ID, v); invalidateReads();
  };
  expect(send(await planBufferAdd(ctx, { market: x.market, owner, amount: 200n * U })).ok).toBe(true);
  const first = await read(), receipt = { receipt: first.address, owner }, wait = () => w.warp(first.pool.withdrawDelaySlots + first.pool.cooldownSlots + 5n);
  const k = { core: ctx.lean.deployment.programs.percolator, dex: ctx.lean.deployment.dex, insuranceModule: ctx.lean.deployment.programs.insuranceModule };
  /** a request as an older page or another client makes it: nothing in front */
  const bareAsk = async () => expect(send({ instructions: await poolRequestIxs(conn, k, receipt), signers: [] }).ok).toBe(true);
  return { ...s, owner, send, read, purse, set, receipt, wait, first, bareAsk, buffer: () => w.market(x.market).buffer as bigint };
}
const ready = (s: Parameters<typeof bufferState>[0]) => { const st = bufferState(s); if (st.at !== "ready") throw new Error(st.at); return st; };

describe.skipIf(!SDK)("the ways out of a loss buffer, on the programs", () => {
  it("a resolved market: fees that came in after the request are shown and paid", async () => {
    const t = await staked(), { w, x, ctx } = t;
    await t.bareAsk();
    t.set({ fees: 100n * U });
    w.send((await planPayoutFirst(ctx, { market: x.market, payer: t.wallet.publicKey }))!.instructions, [t.wallet]).must(); // the buffer gets its part
    w.warp(6_000n); w.send([startWindDown(w.programs.percolator, { market: x.market })]).must(); w.send([resolveMarket(w.programs.percolator, { market: x.market })]).must();
    const s = await t.read(); expect(w.market(x.market).status).toBe(STATUS.RESOLVED);
    const full = (s.receipt.shares * t.buffer()) / s.pool.pool.totalShares;
    expect(full).toBeGreaterThan(s.receipt.shares * t.first.pool.money / t.first.pool.pool.totalShares);
    expect(ready(s).pays).toBe(full);
    const had = t.purse(); expect(t.send(await planBufferTake(ctx, { ...t.receipt, shown: full })).ok).toBe(true);
    expect(t.purse() - had).toBe(full);
  }, 60_000);

  it("a running market: the take pays the waiting fees out first, so the leaver's part comes along", async () => {
    const t = await staked(), { ctx } = t, before = t.buffer();
    t.set({ fees: 100n * U }); await t.bareAsk(); t.wait();
    const had = t.purse(), plan = await planBufferTake(ctx, t.receipt); expect(plan.first).toBeUndefined();
    expect(t.send(plan).ok).toBe(true);
    const got = t.purse() - had, total = t.first.pool.pool.totalShares, shares = t.first.receipt.shares;
    expect(got).toBe((shares * (t.buffer() + got)) / total); // its full part of the buffer as the payout left it
    expect(got).toBeGreaterThan((shares * before) / total); // more than the buffer held before the payout
  }, 60_000);

  it("the ask pays them out first too", async () => {
    const t = await staked(), { ctx, x, w } = t;
    t.set({ fees: 100n * U });
    expect(t.send(await planBufferAsk(ctx, t.receipt)).ok).toBe(true);
    expect(w.market(x.market).rewardAccrued).toBe(0n);
    const s = await t.read(); expect(s.request!.most).toBe((s.receipt.shares * t.buffer()) / s.pool.pool.totalShares);
  }, 60_000);

  it("a stake while fees wait whose part is large beside the fund: it goes in behind the payout, worth the amount typed", async () => {
    const t = await staked(), { ctx, x, w, owner } = t;
    for (const into of [{}, { receipt: t.receipt.receipt }]) { // a new receipt, then more into the one that is there
      t.set({ fees: 100n * U });
      const had = t.purse(), held = (await readBuffers(ctx, owner)).reduce((n, s) => n + s.receipt.shares, 0n);
      invalidateReads(); forgetScans();
      const plan = await planBufferAdd(ctx, { market: x.market, owner, amount: 10n * U, ...into });
      expect(t.send(plan).code).toBeUndefined();
      expect(w.market(x.market).rewardAccrued).toBe(0n);
      expect(had - t.purse()).toBe(10n * U);
      invalidateReads(); forgetScans();
      const now = await readBuffers(ctx, owner), got = now.reduce((n, s) => n + s.receipt.shares, 0n) - held, { pool } = now[0]!;
      expect((got * pool.money) / pool.pool.totalShares).toBeGreaterThan((10n * U * 99n) / 100n);
    }
  }, 60_000);

  it("a used-up buffer while fees wait: shown with its part, asked for and taken", async () => {
    const t = await staked(), { ctx } = t;
    t.set({ buffer: 0n, fees: 100n * U });
    let s = await t.read(); expect(s.worth).toBeGreaterThan(0n);
    expect(t.send(await planBufferAsk(ctx, { ...t.receipt, amount: s.worth, shown: s.worth, had: s.receipt.shares })).ok).toBe(true);
    t.wait(); s = await t.read(); const pays = ready(s).pays; expect(pays).toBeGreaterThan(0n);
    const had = t.purse(); expect(t.send(await planBufferTake(ctx, { ...t.receipt, shown: pays })).ok).toBe(true); expect(t.purse() - had).toBe(pays);
  }, 60_000);

  it("somebody else pays out between the plan and the send: refused with 909, and the step goes alone", async () => {
    const t = await staked(), { ctx, x, w } = t;
    t.set({ fees: 100n * U }); await t.bareAsk(); t.wait();
    const plan = await planBufferTake(ctx, t.receipt);
    w.send((await planPayoutFirst(ctx, { market: x.market, payer: t.wallet.publicKey }))!.instructions, [t.wallet]).must();
    expect(t.send(plan).code).toBe(909);
    expect(t.send(await planBufferTake(ctx, t.receipt, true)).ok).toBe(true);
  }, 60_000);

  it("the creator's usual account given away: the further account and the payout still reach the chain with the take", async () => {
    const t = await staked(), { ctx, x, w } = t, { mint } = await ctx.lean.client.vaultAccounts(), usual = getAssociatedTokenAddressSync(mint, x.creator.publicKey);
    w.send([createAssociatedTokenAccountIdempotentInstruction(t.owner, usual, x.creator.publicKey, mint)], [t.wallet]).must();
    const d = w.data(usual) as Buffer; new PublicKey(PublicKey.default).toBuffer().copy(d, 32); d[32] = 7; w.setData(usual, TOKEN_PROGRAM_ID, d);
    t.set({ fees: 100n * U }); await t.bareAsk(); t.wait();
    const plan = await planBufferTake(ctx, t.receipt);
    if (plan.first) expect(t.send(plan.first).ok).toBe(true);
    expect(t.send(plan.first ? await planBufferTake(ctx, t.receipt, true) : plan).ok).toBe(true);
    expect(w.market(x.market).rewardAccrued).toBe(0n);
  }, 60_000);
});
