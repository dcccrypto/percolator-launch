// @vitest-environment node
/**
 * The insurance fund's Withdraw press in a settled market, through the app's own plans, on the REAL programs: the wallet gets the figure that the button is given (`bufferState().pays`; no button is drawn here).
 * settled-stake.test.ts holds the instruction that is built; these rows hold the payment. Needs the SDK's checkout and the program files (see real-world.ts); run by the "Real program rows" workflow.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { MktOff, STATUS, resolveMarket, startWindDown } from "@percolator/lean";
import { bufferState, planBufferAdd, planBufferAsk, planBufferTake, readBuffers } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { PROGRAM_LOADER, programDataOf } from "@/lib/engine/addons/views/programs-now";
import { SDK, U, deliver, inFourParts, liquidityShare, realWorld } from "./real-world";

/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
type Any = any;

/** the page lifts a settled stake only when the node says which Launcher is there, by the length of its program account (45 bytes and the program). LiteSVM keeps none: said here as devnet says it */
function answersForTheLauncher(ctx: Any) {
  const at = programDataOf(ctx.dep.launcher.program).toBase58(), space = 45 + readFileSync(join(process.env.LEAN_ORDERS_ELF_DIR!, "launcher.so")).length;
  ctx.conn._rpcRequest = async (_m: string, [key]: [string]) => ({ result: { value: key === at ? { owner: PROGRAM_LOADER.toBase58(), space } : null } });
}

/** a wallet with 200 in the insurance fund of a market that runs */
async function staked() {
  const s = await inFourParts(() => realWorld("user")), { w, x, wallet, ctx } = s, owner = wallet.publicKey;
  expect(liquidityShare(s)).toBe(4_800n); // the split of devnet's launches
  answersForTheLauncher(ctx);
  const { mint } = await ctx.lean.client.vaultAccounts(), ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, 300n * U);
  w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, 300n * U)], [wallet]).must();
  const send = (p: Any) => { invalidateReads(); return deliver(w, [wallet])(p.instructions, p.signers); };
  const read = async () => { invalidateReads(); forgetScans(); return (await readBuffers(ctx, owner))[0]!; };
  const purse = () => (w.data(ata) as Buffer).readBigUInt64LE(64);
  /** the fund holds `pct` thousandths of what it holds now; the money in the dex's vault with it */
  const fund = (pct: bigint) => {
    const d = w.data(x.market) as Buffer, v = w.data(w.vault) as Buffer, was = d.readBigUInt64LE(MktOff.buffer), to = (was * pct) / 1000n;
    v.writeBigUInt64LE(v.readBigUInt64LE(64) + to - was, 64); d.writeBigUInt64LE(to, MktOff.buffer);
    w.setData(x.market, w.programs.percolator, d); w.setData(w.vault, TOKEN_PROGRAM_ID, v); invalidateReads();
  };
  const settle = () => { w.warp(6_000n); w.send([startWindDown(w.programs.percolator, { market: x.market })]).must(); w.send([resolveMarket(w.programs.percolator, { market: x.market })]).must(); invalidateReads(); };
  expect(send(await planBufferAdd(ctx, { market: x.market, owner, amount: 200n * U })).ok).toBe(true);
  const first = await read(), at = { receipt: first.address, owner };
  return { ...s, send, read, purse, fund, settle, at, first };
}
/** to a hundredth of a cent: the shares' arithmetic rounds down */
const near = (got: bigint, want: bigint) => { expect(got - want).toBeLessThanOrEqual(100n); expect(want - got).toBeLessThanOrEqual(100n); };
const ready = (s: Any) => { const st = bufferState(s); if (st.at !== "ready") throw new Error(`the request is ${st.at}, not ready`); return st; };

describe.skipIf(!SDK)("the Withdraw press in a settled market", () => {
  it.each([
    ["all of it, the fund up by half", undefined, 1500n],
    ["all of it, the fund up by 2 percent", undefined, 1020n],
    ["all of it, the fund up by half a percent", undefined, 1005n],
    ["a part of it, the fund up by half", 50n * U, 1500n],
    ["all of it, the fund down by 30 percent", undefined, 700n],
  ] as const)("pays what the button shows (%s)", async (_name, amount, pct) => {
    const t = await staked(), { worth, receipt } = t.first, asked = amount ?? worth;
    expect(t.send(await planBufferAsk(t.ctx, amount ? { ...t.at, amount, shown: worth, had: receipt.shares } : t.at)).ok).toBe(true);
    t.fund(pct); t.settle();
    expect(t.w.market(t.x.market).status).toBe(STATUS.RESOLVED);
    const { pays } = ready(await t.read()), had = t.purse();
    // the shares' part, above or under what was asked for, as the fund went
    expect(pays > asked).toBe(pct > 1000n); expect(pays < asked).toBe(pct < 1000n);
    near(pays, (asked * pct) / 1000n);
    expect(t.send(await planBufferTake(t.ctx, { ...t.at, shown: pays })).ok).toBe(true);
    expect(t.purse() - had).toBe(pays);
    // a part leaves the other shares in the fund
    if (amount) near((await t.read()).receipt.shares, receipt.shares - (receipt.shares * amount) / worth);
    else expect((await readBuffers(t.ctx, t.at.owner)).filter((b) => b.receipt.shares > 0n)).toEqual([]);
  }, 60_000);
  it("goes out when the market was settled after the page was drawn, and pays the shares' part", async () => {
    const t = await staked();
    expect(t.send(await planBufferAsk(t.ctx, t.at)).ok).toBe(true);
    t.fund(1500n); t.w.warp(6_000n);
    const drawn = ready(await t.read()).pays;
    t.settle();
    const now = ready(await t.read()).pays, had = t.purse();
    expect(now).toBeGreaterThan(drawn);
    expect(t.send(await planBufferTake(t.ctx, { ...t.at, shown: drawn })).ok).toBe(true);
    expect(t.purse() - had).toBe(now);
  }, 60_000);
  it("pays what the button shows when nothing came in", async () => {
    const t = await staked();
    expect(t.send(await planBufferAsk(t.ctx, t.at)).ok).toBe(true);
    t.settle();
    const { pays } = ready(await t.read()), had = t.purse();
    expect(t.send(await planBufferTake(t.ctx, { ...t.at, shown: pays })).ok).toBe(true);
    expect(t.purse() - had).toBe(pays);
  }, 60_000);
});
