// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { launchTokenFlow, pendingLaunches, ELSEWHERE, UNKNOWN_FIRST } from "@/lib/engine/addons/token-launch";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { notTaken } from "@/lib/tx";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function setupLaunch(errorKind: "timeout" | "notTaken") {
  const s = await realWorld();
  const { w, x, conn, ctx } = s;
  const creator = Keypair.generate();
  w.fund(creator.publicKey);
  const mint = ctx.lean.deployment.quoteMint;
  const creatorAta = getAssociatedTokenAddressSync(mint, creator.publicKey);
  const src = w.tokenAccount(creator.publicKey, 5_000n * U);
  w.send([
    createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, creatorAta, creator.publicKey, mint),
    createTransferInstruction(src, creatorAta, creator.publicKey, 5_000n * U),
  ], [creator]).must();
  const fullConn = Object.assign(Object.create(conn), {
    getBalance: async () => 5_000_000_000,
    getTokenAccountBalance: async () => ({ value: { amount: String(5_000n * U) } }),
    getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }),
    getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
  });
  const fullCtx = { ...ctx, conn: fullConn, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as any;
  const store = memoryLaunchStore();
  const feedOffer = { status: "active" as const, feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] };
  let createdRecord: PublicKey | null = null;
  let calls = 0;
  const sender = vi.fn(async ({ plan }: any) => {
    calls++;
    const tx = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...plan.instructions);
    tx.sign(creator, ...plan.signers);
    const res = w.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()) as never);
    if (typeof res.err === "function" && res.err()) throw new Error(`svm err: ${res.err()}`);
    if (calls === 1) {
      createdRecord = plan.signers[0].publicKey;
      if (errorKind === "timeout") throw new Error("Confirmation timeout (90s) — tx may still land. Check explorer: sig0");
      throw notTaken(new Error("Blockhash not found"));
    }
    return `sig-${calls}`;
  });
  const wallet = { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => t };
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  return { w, fullCtx, creator, store, feedOffer, sender, wallet, args, getRecord: () => createdRecord! };
}

describe.skipIf(!SDK)("F04: createMarket destroys relay secret key on notTaken even when tx 0 landed on chain", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: when tx 0 lands but throws Confirmation timeout (mayStillLand), relay key is preserved and launch finishes", async () => {
    const h = await setupLaunch("timeout");
    const res = await launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: async () => h.feedOffer, sender: h.sender as never, sleep: async () => {} }, h.args);
    expect(res.state.stage).toBe("ready");
  }, 60_000);

  it("repro: when tx 0 lands but throws notTaken (429 resend on lagging node), dropPending destroys relay key and resume permanently fails with ELSEWHERE", async () => {
    const h = await setupLaunch("notTaken");
    await expect(
      launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: async () => h.feedOffer, sender: h.sender as never, sleep: async () => {} }, h.args)
    ).rejects.toThrow(/429 Too Many Requests/);

    const saved = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey);
    const resumeErr = await launchTokenFlow(
      { ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: async () => h.feedOffer, sender: h.sender as never, sleep: async () => {} },
      { ...h.args, resume: h.getRecord() }
    ).then(() => null, (e: Error) => e.message);

    expect(saved.length).toBe(1);
    expect(resumeErr).not.toBe(ELSEWHERE);
  }, 60_000);
});
