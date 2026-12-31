// @vitest-environment node
/** A part of a stake on the real programs, by the panel's own plans: asked for, waited for, taken; the rest stays in the same receipt, more goes into it, and at the end all of it comes out. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { askedFor, bufferState, planBufferAdd, planBufferAsk, planBufferTake, readBuffers } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
const SDK = process.env.LEAN_SDK, U = 1_000_000n;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
describe.skipIf(!SDK)("a part of a stake", () => {
  it.each([50n * U, 1n * U, 33_333_333n, 199_980_000n])("%s atoms of 200 dollars", async (part) => {
    const at = (f: string) => import(/* @vite-ignore */ `${SDK}/test/e2e/${f}.ts`) as Promise<Any>, [{ LaunchWorld, ORDERS_DIR }, { stackManifest }] = await Promise.all([at("launch-world"), at("manifest")]);
    const w: Any = new LaunchWorld(undefined, ORDERS_DIR), x: Any = w.userMarket(), me = Keypair.generate(), owner = me.publicKey; w.fund(owner); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); for (let i = 0; i < 5; i++) w.tick(x, 100n * U);
    const conn = w.connection() as Connection, lean = new LeanAdapter(conn, deploymentFromManifest(stackManifest(w, { COIN: x }))), ctx = { conn, lean, dep: { risk: { program: w.addons.riskController }, feedRelay: w.addons.feedRelay } } as unknown as AddonsContext;
    const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } = await import("@solana/spl-token"), { mint } = await lean.client.vaultAccounts(), ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, 300n * U);
    w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, 300n * U)], [me]).must();
    const purse = () => (w.data(ata) as Buffer).readBigUInt64LE(64), read = async () => { invalidateReads(); return readBuffers(ctx, owner); }, go = async (p: Promise<Any>) => { const { instructions, signers } = await p; w.send(instructions, [me, ...signers]).must(); };
    await go(planBufferAdd(ctx, { market: x.market, owner, amount: 200n * U })); let [s] = await read(); const receipt = { receipt: s!.address, owner }, wait = () => w.warp(s!.pool.withdrawDelaySlots + s!.pool.cooldownSlots + 5n), all = s!.receipt.shares, had = purse(), put = s!.worth; expect(200n * U - put).toBeLessThanOrEqual(1_000n); // the pool keeps the first shares
    await go(planBufferAsk(ctx, { ...receipt, amount: part, shown: s!.worth })); [s] = await read(); expect(s!.request!.shares).toBeLessThan(all); const said = askedFor(s!)!; expect(said.pays - part).toBeGreaterThanOrEqual(0n); expect(said.pays - part).toBeLessThanOrEqual(2n); expect(said.pays + said.stays).toBeLessThanOrEqual(put); expect(put - said.pays - said.stays).toBeLessThanOrEqual(2n);
    wait(); [s] = await read(); expect(bufferState(s!).at).toBe("ready"); await go(planBufferTake(ctx, { ...receipt, shown: said.pays })); expect(purse() - had).toBe(said.pays);
    [s] = await read(); expect(s!.address.equals(receipt.receipt)).toBe(true); expect(s!.request).toBeNull(); expect(s!.worth).toBe(said.stays);
    await go(planBufferAdd(ctx, { market: x.market, owner, amount: 20n * U, receipt: receipt.receipt })); [s] = await read(); expect(s!.worth).toBeGreaterThanOrEqual(said.stays + 20n * U - 2n);
    await go(planBufferAsk(ctx, { ...receipt, amount: s!.worth, shown: s!.worth })); [s] = await read(); expect(s!.request!.shares).toBe(s!.receipt.shares); wait(); await go(planBufferTake(ctx, receipt)); expect(await read()).toEqual([]); expect(w.exists(receipt.receipt)).toBe(false); expect(had + put - purse()).toBeLessThanOrEqual(8n); // all of it is back in the wallet, but for rounding vi.restoreAllMocks();
  }, 60_000);
  it("all of it, from a page that was read before more went in: only what that page showed is asked for", async () => {
    const at = (f: string) => import(/* @vite-ignore */ `${SDK}/test/e2e/${f}.ts`) as Promise<Any>, [{ LaunchWorld, ORDERS_DIR }, { stackManifest }] = await Promise.all([at("launch-world"), at("manifest")]);
    const w: Any = new LaunchWorld(undefined, ORDERS_DIR), x: Any = w.userMarket(), me = Keypair.generate(), owner = me.publicKey; w.fund(owner); vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); for (let i = 0; i < 5; i++) w.tick(x, 100n * U);
    const conn = w.connection() as Connection, lean = new LeanAdapter(conn, deploymentFromManifest(stackManifest(w, { COIN: x }))), ctx = { conn, lean, dep: { risk: { program: w.addons.riskController }, feedRelay: w.addons.feedRelay } } as unknown as AddonsContext;
    const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } = await import("@solana/spl-token"), { mint } = await lean.client.vaultAccounts(), ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, 900n * U);
    w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, 900n * U)], [me]).must();
    const purse = () => (w.data(ata) as Buffer).readBigUInt64LE(64), read = async () => { invalidateReads(); return readBuffers(ctx, owner); }, go = async (p: Promise<Any>) => { const { instructions, signers } = await p; w.send(instructions, [me, ...signers]).must(); };
    await go(planBufferAdd(ctx, { market: x.market, owner, amount: 200n * U })); let [s] = await read(); const receipt = { receipt: s!.address, owner }, wait = () => w.warp(s!.pool.withdrawDelaySlots + s!.pool.cooldownSlots + 5n), all = s!.receipt.shares, had = purse(), put = s!.worth; expect(200n * U - put).toBeLessThanOrEqual(1_000n); // the pool keeps the first shares
    const shown = s!.worth, shares = s!.receipt.shares; // page A: $200, "Max" typed
    await go(planBufferAdd(ctx, { market: x.market, owner, amount: 600n * U, receipt: receipt.receipt })); // page B (or a phone) deposits 600 more
    invalidateReads(); await go(planBufferAsk(ctx, { ...receipt, amount: shown, shown, had: shares })); [s] = await read();
    const asked = askedFor(s!)!; expect(asked.pays - shown < 10_000n && shown - asked.pays < 10_000n, `${asked.pays} for ${shown}`).toBe(true); expect(asked.stays).toBeGreaterThan(599n * U); void all; void had; void put; void wait; void purse;
  }, 60_000);
});
