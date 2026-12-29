// @vitest-environment node
/** The first four written by the attacker's seat of round 5: a stake asks the wallet once. sendBufferAdd with the app's REAL runPlan, sendPlan and sendTx; only the node and the wallet are played. The other staker lands while this wallet's window is open. */
import { afterEach, expect, it, vi } from "vitest";
import { Keypair, SendTransactionError, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
/** the wallet that signs and sends by itself is used on mainnet only (lib/tx.ts) */ const P = vi.hoisted(() => ({ net: "devnet" }));
vi.mock("@/lib/config", async (o) => ({ ...(await o<object>()), getConfig: () => ({ network: P.net, rpcUrl: "https://api.devnet.solana.com" }), getNetwork: () => P.net }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), planPayoutFirst: async () => ({ label: "pay", instructions: [new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([77]) })], signers: [] }) }));
vi.mock("@percolator/lean", async (o) => ({ ...(await o<object>()), poolDepositIxs: async () => [new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([88]) })] }));
import { sendBufferAdd } from "@/lib/engine/addons/buffer";
const refusal = () => new SendTransactionError({ action: "send", signature: "", transactionMessage: "Transaction simulation failed: Error processing Instruction 2: custom program error: 0x38d", logs: [] });
afterEach(() => { P.net = "devnet"; });
for (const net of ["devnet", "mainnet"]) for (const kind of ["signTransaction", "signAndSendTransaction"] as const) for (const topUp of [true, false]) it(`${net}, ${kind}, ${topUp ? "into a receipt that is there" : "a new receipt"}: fees are paid out by somebody else while the wallet asks`, async () => {
  P.net = net; const kp = Keypair.generate(), asked: string[] = []; let paid = false, sims = 0, posts = 0;
  const what = (t: Transaction) => (t.instructions.some((i) => i.data[0] === 77) ? "pay-out + stake" : "stake alone");
  const conn = { rpcEndpoint: "https://api.devnet.solana.com", getRecentPrioritizationFees: async () => [], getBalance: async () => 1e9, getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getMinimumBalanceForRentExemption: async () => 1,
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 10 }), getBlockHeight: async () => 1, isBlockhashValid: async () => ({ value: true }), getAccountInfo: async () => null,
    simulateTransaction: async () => { sims++; return { value: { err: null, logs: [], unitsConsumed: 5_000 } }; },
    sendRawTransaction: async (b: Uint8Array) => { posts++; if (what(Transaction.from(b)) !== "stake alone" && paid) throw refusal(); return "landed"; }, getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] }) } as unknown as Connection;
  const ask = (t: Transaction) => { asked.push(what(t)); paid = true; };
  const wallet = { publicKey: kp.publicKey, ...(kind === "signTransaction" ? {} : { signAndSendTransaction: async (t: Transaction) => { ask(t); if (what(t) !== "stake alone") throw refusal(); return new Uint8Array(64).fill(3); } }), signTransaction: async (t: Transaction) => { ask(t); t.partialSign(kp); return t; } };
  const mint = Keypair.generate().publicKey, ctx = { conn, lean: { client: { vaultAccounts: async () => ({ mint }) }, isTransientError: () => false, explainError: () => "refused", deployment: { programs: { percolator: mint, insuranceModule: mint }, dex: mint, quoteMint: mint } }, dep: {} } as never;
  const r = await sendBufferAdd({ ctx, wallet: wallet as never, sleep: async () => {} } as never, "stake", { market: mint, owner: kp.publicKey, amount: 5n, ...(topUp ? { receipt: Keypair.generate().publicKey } : {}) }).then(() => "staked", (e: Error) => `refused: ${e.message}`);
  expect(asked.length).toBe(1);
}, 60_000);

/** the same, with the node or the wallet as `how` says; the fees are paid out already when `how.early` */
const stake = async (how: { early?: boolean; onChain?: boolean; decline?: unknown }) => {
  const kp = Keypair.generate(), asked: string[] = [], mint = Keypair.generate().publicKey; let landed = "", sims = 0;
  const what = (t: Transaction) => (t.instructions.some((i) => i.data[0] === 77) ? "pay-out + stake" : "stake alone"), none = { err: { InstructionError: [2, { Custom: 909 }] }, logs: ["Program log: x", "Program failed: custom program error: 0x38d"] };
  const conn = { rpcEndpoint: "https://api.devnet.solana.com", getRecentPrioritizationFees: async () => [], getBalance: async () => 1e9, getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getMinimumBalanceForRentExemption: async () => 1,
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 10 }), getBlockHeight: async () => 1, isBlockhashValid: async () => ({ value: true }), getAccountInfo: async () => null, getTransaction: async () => ({ meta: { ...none, logMessages: none.logs } }),
    simulateTransaction: async () => ({ value: how.early && !sims++ ? { ...none, unitsConsumed: 5 } : { err: null, logs: [], unitsConsumed: 5_000 } }),
    sendRawTransaction: async (b: Uint8Array) => { landed = what(Transaction.from(b)); return "sig"; }, getSignatureStatuses: async () => ({ value: [{ confirmationStatus: "confirmed", err: how.onChain && landed !== "stake alone" ? none.err : null }] }) } as unknown as Connection;
  const wallet = { publicKey: kp.publicKey, signTransaction: async (t: Transaction) => { asked.push(what(t)); if (how.decline) throw how.decline; t.partialSign(kp); return t; } };
  const ctx = { conn, lean: { client: { vaultAccounts: async () => ({ mint }) }, isTransientError: () => false, explainError: () => "refused", deployment: { programs: { percolator: mint, insuranceModule: mint }, dex: mint, quoteMint: mint } }, dep: {} } as never;
  const end = await sendBufferAdd({ ctx, wallet: wallet as never, sleep: async () => {} } as never, "stake", { market: mint, owner: kp.publicKey, amount: 5n, receipt: Keypair.generate().publicKey }).then(() => "staked", () => "refused");
  return { asked, end };
};
it("the fees are gone before the wallet is asked: the stake goes in alone, with one window", async () => expect(await stake({ early: true })).toEqual({ asked: ["stake alone"], end: "staked" }), 60_000);
it("it failed on chain with that refusal: no second window", async () => expect(await stake({ onChain: true })).toEqual({ asked: ["pay-out + stake"], end: "refused" }), 60_000);
it("the window ended with that very refusal in its words: no second window", async () => expect(await stake({ decline: new Error("custom program error: 0x38d") })).toEqual({ asked: ["pay-out + stake"], end: "refused" }), 60_000);
