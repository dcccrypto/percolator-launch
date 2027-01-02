/** The local stack for the long-tail tests: the real programs, the app's own registrar, and people with money. See token-launch-local.it.test.ts for how to run it. */
import { appendFileSync, readFileSync } from "node:fs";
import { Connection, Keypair, SystemProgram, Transaction, sendAndConfirmTransaction, type Signer } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createMintToInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import { createAddonsContext } from "@/lib/engine/addons/loader";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher";
import { U, type TokenLaunchDeps, type TokenStage } from "@/lib/engine/addons/token-launch";
import { BusyError, type FeedReply } from "@/lib/feeds/client";
import { registerFeed } from "@/lib/feeds/registrar";
import { diskFetch } from "./jup-disk";

const { LEAN_LOCAL_RPC: RPC, LEAN_LOCAL_MANIFEST: MANIFEST, LEAN_LOCAL_FUNDER: FUNDER, LEAN_LOCAL_FEED_ADMIN: ADMIN, LT_DISK, LT_LOG } = process.env;
export const HERE = !!(RPC && MANIFEST && FUNDER && ADMIN);
export const say = (s: string) => { const line = `${new Date().toISOString().slice(11, 19)} ${s}`; if (LT_LOG) appendFileSync(LT_LOG, line + "\n"); else console.log(line); };
export const later = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const keyFile = (f: string) => Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(f, "utf8")) as number[]));

export async function localChain() {
  __setEngineForTest("lean");
  const conn = new Connection(RPC!, "confirmed"), m = JSON.parse(readFileSync(MANIFEST!, "utf8")), funder = keyFile(FUNDER!), admin = keyFile(ADMIN!);
  const ctx = (await createAddonsContext(conn, await createEngineAdapter(conn, m), m))!.ctx;
  /** the server's side: the same registrar the route calls */
  const feed = async (mint: string, quote: boolean): Promise<FeedReply> => {
    const send = async (c: Connection, tx: Transaction, signers: Signer[]) => sendAndConfirmTransaction(c, tx, signers, { commitment: "confirmed" });
    const r = await registerFeed({ conn, admin, ids: { program: ctx.dep.pushFeed!.program, set: ctx.dep.pushFeed!.set }, send, ...(LT_DISK ? { fetch: diskFetch(LT_DISK) } : {}) }, mint, `ip${Math.random()}`, quote);
    if (r.status === "unavailable") throw new BusyError(r.error);
    if (r.status === "limited") throw new Error(r.error);
    return r;
  };
  async function user(usdc = 5_000n * U, sol = 200_000_000) {
    const kp = Keypair.generate(), mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, kp.publicKey);
    await sendAndConfirmTransaction(conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: kp.publicKey, lamports: sol }),
      createAssociatedTokenAccountIdempotentInstruction(funder.publicKey, ata, kp.publicKey, mint), createMintToInstruction(mint, ata, funder.publicKey, usdc)), [funder], { commitment: "confirmed" });
    const approvals: number[] = [], stages: TokenStage[] = [], store = memoryLaunchStore(), sign = (t: Transaction) => { t.partialSign(kp); return t; };
    const wallet = { publicKey: kp.publicKey, signTransaction: async (t: Transaction) => { approvals.push(1); return sign(t); }, signAllTransactions: async (ts: Transaction[]) => { approvals.push(ts.length); return ts.map(sign); } };
    const d = { ctx, wallet, store, feed, onStage: (s: TokenStage) => { stages.push(s); say(`  ${s}`); } } as unknown as TokenLaunchDeps;
    return { kp, wallet, approvals, stages, store, d, bal: async () => BigInt((await conn.getTokenAccountBalance(ata, "confirmed")).value.amount), lamports: () => conn.getBalance(kp.publicKey, "confirmed") };
  }
  return { conn, ctx, funder, admin, feed, user };
}
export type LocalChain = Awaited<ReturnType<typeof localChain>>;
export type LocalUser = Awaited<ReturnType<LocalChain["user"]>>;
