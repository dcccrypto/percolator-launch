// @vitest-environment node
/** Finish launch, when the token's price has stopped since the launch was left. On the real programs. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { startWindDown } from "@percolator/lean";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { launchTokenFlow, pendingLaunches, type TokenStage } from "@/lib/engine/addons/token-launch";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function setup() {
  const s = await realWorld(), { w, x, conn, ctx } = s, creator = Keypair.generate(); w.fund(creator.publicKey);
  const mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, creator.publicKey), src = w.tokenAccount(creator.publicKey, 5_000n * U);
  w.send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata, creator.publicKey, mint), createTransferInstruction(src, ata, creator.publicKey, 5_000n * U)], [creator]).must();
  const bal = async () => Buffer.from((await conn.getAccountInfo(ata))!.data).readBigUInt64LE(64);
  const full = Object.assign(Object.create(conn), {
    getBalance: async () => 5_000_000_000, getTokenAccountBalance: async () => ({ value: { amount: String(await bal()) } }), getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
  });
  const fctx = { ...ctx, conn: full, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as any;
  const labels: string[] = [];
  const put = (plan: any) => {
    labels.push(plan.label);
    const tx = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...plan.instructions); tx.sign(creator, ...plan.signers);
    const r = w.svm.sendTransaction(getTransactionDecoder().decode(tx.serialize()) as never); if (typeof r.err === "function" && r.err()) throw new Error(`svm err: ${r.err()} ${r.meta().logs().slice(-3).join(" | ")}`);
    return "sig";
  };
  const wallet = { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => t }, store = memoryLaunchStore();
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  return { w, x, conn: full, fctx, creator, bal, labels, put, wallet, store, args };
}
const stopAt = (at: TokenStage) => (s: TokenStage) => { if (s === at) throw new Error(`closed at ${s}`); };

describe.skipIf(!SDK)("Finish launch after a wait", () => {
  for (const at of ["price", "open"] as const) for (const slots of [2n, 1_000n, 9_100n]) it(`left before "${at}"; ${slots} slots without a post and a crank`, async () => {
    const h = await setup(); let clock = 1_000; const feed = vi.fn(async () => ({ status: "ready" as const, feed: h.x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }));
    const d = { ctx: h.fctx, wallet: h.wallet, store: h.store, feed, sender: (async ({ plan }: any) => h.put(plan)) as never, sleep: async (ms: number) => { clock += ms; }, now: () => clock };
    await launchTokenFlow({ ...d, onStage: stopAt(at) } as never, h.args).then(() => { throw new Error("ran through"); }, (e: Error) => expect(e.message).toMatch(/closed at/));
    const p = pendingLaunches(h.store, h.w.lcfg.publicKey, h.creator.publicKey)[0]!, market = new PublicKey(p.market), before = await h.bal(); h.w.warp(slots);
    const r = await launchTokenFlow(d as never, { ...h.args, resume: new PublicKey(p.record) }).then((x) => x.state.stage as string, (e: Error) => e.message), paid = (before - (await h.bal())) / U, m = h.w.market(market);
    const end = h.w.send([startWindDown(h.fctx.lean.deployment.programs.percolator, { market })], []);
    console.log(`left before "${at}", ${slots} slots: ${paid} USDC went into the vault; the mark is ${h.w.slot - m.lastOracleSlot} slots old, at ${m.maxStaleness} anybody can end the market: ${end.ok ? "ended" : `refused (${end.code})`}; the page says: ${r}`);
    if (slots === 2n) { expect(r).toBe("ready"); expect(paid).toBe(1_000n); } else { expect(paid).toBe(0n); expect(r).toMatch(/Press Finish launch/); }
  }, 60_000);
});
