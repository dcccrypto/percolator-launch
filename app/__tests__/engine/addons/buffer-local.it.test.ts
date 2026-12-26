// @vitest-environment node
/** The creator's way out of the loss buffer, on the REAL programs on a local chain (run like token-launch-local.it.test.ts): ask, change their mind, ask again, too early, wait, take. */
import { expect, it, describe } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { DEFAULT_BUFFER, launchTokenFlow, U } from "@/lib/engine/addons/token-launch";
import { runPlan } from "@/lib/engine/addons/context";
import { bufferState, bufferWait, planBufferAsk, planBufferKeep, planBufferTake, readBuffers } from "@/lib/engine/addons/buffer";
import { invalidateReads } from "@/lib/engine/poll";
import { HERE, later, localChain, say } from "./local-chain";

describe.skipIf(!HERE)("the loss buffer comes back to its creator", () => {
  it("ask, keep, ask, wait, take", async () => {
    const { conn, ctx, user } = await localChain(), u = await user(), owner = u.kp.publicKey, mint = process.env.TOKENS?.split(",")[0] ?? "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump";
    const r = await launchTokenFlow(u.d, { mint, symbol: "T", choices: { spreadBps: 150n, lpAmount: 1_000n * U, bufAmount: DEFAULT_BUFFER } });
    const read = async () => { invalidateReads(); return (await readBuffers(ctx, owner)).filter((s) => s.pool.market.equals(new PublicKey(r.market))); };
    let [s] = await read(); expect(s).toBeDefined(); say(`buffer ${s!.worth} of ${DEFAULT_BUFFER}, can leave ${bufferWait(s!)} after asking`);
    expect(s!.worth <= DEFAULT_BUFFER && s!.worth >= (DEFAULT_BUFFER * 99n) / 100n).toBe(true); expect(bufferState(s!)).toEqual({ at: "in" });
    const at = { receipt: s!.address, owner }, go = (what: string, plan: Parameters<typeof runPlan>[2]) => runPlan(u.d, what, plan);
    await go("ask", () => planBufferAsk(ctx, at)); [s] = await read(); expect(bufferState(s!).at).toBe("waiting");
    await go("keep", () => planBufferKeep(ctx, at)); [s] = await read(); expect(bufferState(s!).at).toBe("in");
    await go("ask", () => planBufferAsk(ctx, at)); [s] = await read(); const all = s!.request!.shares === s!.receipt.shares; expect(all).toBe(true);
    await expect(go("take", () => planBufferTake(ctx, { ...at, all }))).rejects.toThrow(); // too early
    const ata = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, owner), bal = async () => BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount), before = await bal();
    for (let st = bufferState(s!); st.at !== "ready"; st = bufferState((await read())[0]!)) { say(`  ${JSON.stringify(st)}`); await later(20_000); }
    [s] = await read(); const st = bufferState(s!); if (st.at !== "ready") throw new Error(st.at);
    await go("take", () => planBufferTake(ctx, { ...at, all })); const got = (await bal()) - before;
    say(`took ${got}, shown ${st.pays}`); expect(got).toBe(st.pays); expect(await read()).toEqual([]); expect(await conn.getAccountInfo(at.receipt, "confirmed")).toBeNull();
  }, 1_500_000);
});
