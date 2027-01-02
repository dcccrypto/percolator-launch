// @vitest-environment node
/** The first transaction of a launch is in, and the node (or the proxy) says that it was refused: the launch goes on with the accounts that are there, and their only keys are not thrown away. Real programs, real lib/tx.ts, real signatures. */
import { expect, it, vi } from "vitest";
import { Keypair, SendTransactionError, type Transaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import bs58 from "bs58";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { launchTokenFlow, pendingLaunches } from "@/lib/engine/addons/token-launch";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { U, realWorld } from "./real-world";
const pf = (m: string) => new SendTransactionError({ action: "send", signature: "", transactionMessage: m, logs: [] });
const ANSWERS: Record<string, () => Error> = {
  "account in use": () => pf("Transaction simulation failed: Error processing Instruction 2: custom program error: 0x0"), "node is behind": () => pf("Node is behind by 150 slots"), "403": () => new Error("403 Forbidden: "), "400": () => new Error("400 Bad Request: "),
};
const cases = [...[true, false].flatMap((together) => Object.keys(ANSWERS).map((name) => ({ name, together, lands: true }))), { name: "400", together: true, lands: false }];
it.skipIf(!process.env.LEAN_SDK).each(cases)("$name, together $together, it is in: $lands", async ({ name, together, lands }) => {
  const err = ANSWERS[name]!;
  vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {});
  const { w, x, conn, ctx } = await realWorld(), creator = Keypair.generate(); w.fund(creator.publicKey); const mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, creator.publicKey), src = w.tokenAccount(creator.publicKey, 5_000n * U);
  w.send([createAssociatedTokenAccountIdempotentInstruction(creator.publicKey, ata, creator.publicKey, mint), createTransferInstruction(src, ata, creator.publicKey, 5_000n * U)], [creator]).must();
  const done = new Map<string, unknown>(); let posts = 0, landedAt = -1, asked = 0; const sent: string[] = [];
  const lam = async () => (await conn.getAccountInfo(creator.publicKey))!.lamports, usdc = async () => Buffer.from((await conn.getAccountInfo(ata))!.data).readBigUInt64LE(64), sol0 = await lam();
  const c = Object.assign(Object.create(conn), {
    rpcEndpoint: "https://api.devnet.solana.com", getBalance: async () => lam(), getTokenAccountBalance: async () => ({ value: { amount: String(await usdc()) } }), getBlockHeight: async () => Number(w.slot), isBlockhashValid: async () => ({ value: true }), getRecentPrioritizationFees: async () => [], getMinimumBalanceForRentExemption: async (n: number) => (n + 128) * 6960,
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }), simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 200_000 } }),
    getSignatureStatuses: async (s: string[]) => ({ context: { slot: Number(w.slot) }, value: s.map((k) => (done.has(k) ? { slot: 1, confirmations: 1, err: done.get(k) ?? null, confirmationStatus: "confirmed" } : null)) }),
    sendRawTransaction: async (raw: Uint8Array) => { if (!lands && !posts++) { landedAt = 0; throw err(); } const n = posts++, sig = bs58.encode(raw.subarray(1, 65)); sent.push(sig); if (done.has(sig)) throw pf("Transaction simulation failed: This transaction has already been processed");
      const res = w.svm.sendTransaction(getTransactionDecoder().decode(raw) as never) as { err?: () => unknown }; if (typeof res.err === "function" && res.err()) throw pf(`Transaction simulation failed: Error processing Instruction 1: ${String(res.err())}`); done.set(sig, null); if (landedAt < 0) { landedAt = n; throw err(); } return sig; },
  });
  const fctx = { ...ctx, conn: c, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as never, store = memoryLaunchStore();
  const sign = (t: Transaction) => { t.partialSign(creator); return t; }, wallet = { publicKey: creator.publicKey, signTransaction: async (t: Transaction) => { asked++; return sign(t); }, ...(together ? { signAllTransactions: async (ts: Transaction[]) => { asked++; return ts.map(sign); } } : {}) };
  const d = { ctx: fctx, wallet, store, feed: async () => ({ status: "active" as const, feed: x.source.toBase58(), lamports: 0, oiCapUsd: 1000, spreadBps: 150, flags: [] }), sleep: async () => {} } as never;
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  const end = await launchTokenFlow(d, args).then((r) => `opened (${r.state.stage})`, (e: Error) => `stopped: ${e.message.slice(0, 110)}`), notes = pendingLaunches(store, w.lcfg.publicKey, creator.publicKey);
  const spent = 5_000n * U - (await usdc()), rent = (sol0 - (await lam())) / 1e9;
  if (!lands) { expect(end).toMatch(/^stopped/); expect(notes).toEqual([]); expect(spent).toBe(0n); return; } // an honest no: nothing is there, so nothing is in the way of the next press
  expect(end).toBe("opened (ready)"); expect(spent).toBe(1_200n * U); expect(rent).toBeLessThan(0.0245); expect(asked).toBeLessThanOrEqual(together ? 2 : 4); expect(landedAt).toBe(0);
}, 150_000);
