// @vitest-environment node
/** A loss buffer that earned more than 1 % while its owner waited. The panel offers "Take out $X": does the press work? And is a buffer in an earlier dex offered back anywhere? */
import { expect, it, describe, vi } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { MktOff, deploymentFromManifest } from "@percolator/lean";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { bufferState, planBufferAdd, planBufferAsk, planBufferKeep, planBufferTake, readBuffers } from "@/lib/engine/addons/buffer";
import { inDexOf } from "@/lib/engine/addons/seat/plans";
import { invalidateReads } from "@/lib/engine/poll";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
const SDK = process.env.LEAN_SDK, U = 1_000_000n;
/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
describe.skipIf(!SDK)("a buffer that earned while its owner waited", () => {
  it.each([50n, 101n, 300n])("a gain of %s bps during the wait", async (gainBps) => {
    const at = (f: string) => import(/* @vite-ignore */ `${SDK}/test/e2e/${f}.ts`) as Promise<Any>;
    const [{ LaunchWorld, ORDERS_DIR }, { stackManifest }] = await Promise.all([at("launch-world"), at("manifest")]);
    const w: Any = new LaunchWorld(undefined, ORDERS_DIR), x: Any = w.userMarket(), me = Keypair.generate(), owner = me.publicKey; w.fund(owner);
    vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000); for (let i = 0; i < 5; i++) w.tick(x, 100n * U);
    const conn = w.connection() as Connection, lean = new LeanAdapter(conn, deploymentFromManifest(stackManifest(w, { COIN: x })), memoryHints()), ctx = { conn, lean, dep: { risk: { program: w.addons.riskController }, feedRelay: w.addons.feedRelay } } as unknown as AddonsContext;
    // the wallet's own USDC account, as in the app
    const { getAssociatedTokenAddressSync, createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction } = await import("@solana/spl-token");
    const { mint } = await lean.client.vaultAccounts(), ata = getAssociatedTokenAddressSync(mint, owner), src = w.tokenAccount(owner, 200n * U);
    w.send([createAssociatedTokenAccountIdempotentInstruction(owner, ata, owner, mint), createTransferInstruction(src, ata, owner, 200n * U)], [me]).must();
    const log: string[] = [], read = async () => { invalidateReads(); return (await readBuffers(ctx, owner)); }, before = w.market(x.market).buffer as bigint;
    const press = async (what: string, plan: () => Promise<Any>) => { try { const p = await plan(); const r = w.send(p.instructions, [me, ...p.signers]); log.push(`${what}: ${r.ok ? "sent" : `REFUSED ${r.code}`}`); return r.ok; } catch (e) { log.push(`${what}: ${friendlyRpcError(e)}`); return false; } };
    await press("add 200", () => planBufferAdd(ctx, { market: x.market, owner, amount: 200n * U }));
    let [s] = await read(); const receipt = { receipt: s!.address, owner }; log.push(`worth ${s!.worth} (market buffer before ${before}), wait ${s!.pool.withdrawDelaySlots} slots`);
    log.push(`seen from another dex of the same programs: ${(await readBuffers(inDexOf(ctx, Keypair.generate().publicKey), owner).catch((e: Error) => [e.message])).length} buffers`);
    /** fees of traders that reach the buffer (Launcher split): the money comes from the pool of fees, so only the split between the two numbers changes */
    const earn = () => { const d = w.data(x.market), at_ = (MktOff as Any).buffer as number, now = d.readBigUInt64LE(at_); d.writeBigUInt64LE(now + (now * gainBps) / 10_000n, at_); w.setData(x.market, w.programs.percolator, d); };
    let got = false;
    for (let round = 1; round <= 3 && !got; round++) {
      await press(`round ${round} ask`, () => planBufferAsk(ctx, receipt)); earn(); w.warp(s!.pool.withdrawDelaySlots + 5n);
      [s] = await read(); const st = bufferState(s!); log.push(`  the button says: ${st.at}${st.at === "ready" ? ` "Take out ${Number(st.pays) / 1e6}"` : ""}, worth ${Number(s!.worth) / 1e6}`);
      got = await press(`round ${round} take`, () => planBufferTake(ctx, { ...receipt }));
      if (!got) await press(`round ${round} keep`, () => planBufferKeep(ctx, receipt));
    }
    process.stderr.write(`\n== gain ${gainBps} bps a wait\n${log.join("\n")}\n`); expect(got).toBe(true);
  }, 60_000);
});
