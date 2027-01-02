// @vitest-environment node
/** The compute limit is what the priority fee is charged on: it follows the simulation that runs before the wallet opens anyway, and never costs a transaction. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ComputeBudgetProgram, Keypair, SystemProgram, Transaction, type Connection, type VersionedTransaction } from "@solana/web3.js";
import { ENGINE_TX_COMPUTE_UNITS, sendPlan } from "@/lib/engine/send";
import { SimulationRefusal } from "@/lib/tx";

const me = Keypair.generate(), BLOCKHASH = Keypair.generate().publicKey.toBase58();
type Sim = { err: unknown; unitsConsumed?: number; logs?: string[] };
const signed: Transaction[] = [];
const wallet = { publicKey: me.publicKey, signTransaction: vi.fn(async (t: Transaction) => { signed.push(t); t.sign(me); return t; }) };
const chain = (sim: () => Promise<Sim>) => ({
  rpcEndpoint: "http://test", simulateTransaction: vi.fn(async (_: VersionedTransaction) => ({ context: { slot: 1 }, value: { logs: [], ...(await sim()) } })),
  getLatestBlockhash: async () => ({ blockhash: BLOCKHASH, lastValidBlockHeight: 100 }), getRecentPrioritizationFees: async () => [], getBalance: async () => 1_000_000_000,
  sendRawTransaction: vi.fn(async () => "1".repeat(88)), getSignatureStatuses: async () => ({ context: { slot: 1 }, value: [{ slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" }] }),
  getSignatureStatus: async () => ({ context: { slot: 1 }, value: { slot: 1, confirmations: 1, err: null, confirmationStatus: "confirmed" } }), getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getBlockHeight: async () => 1,
});
const plan = () => ({ label: "x", signers: [], instructions: [SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1 })] });
/** limit and price per unit the wallet was asked to sign */
const budget = (t: Transaction) => { const d = t.instructions.filter((i) => i.programId.equals(ComputeBudgetProgram.programId)).map((i) => Buffer.from(i.data)); return { limit: d.find((x) => x[0] === 2)!.readUInt32LE(1), price: Number(d.find((x) => x[0] === 3)!.readBigUInt64LE(1)) }; };
const send = async (c: ReturnType<typeof chain>) => sendPlan({ connection: c as unknown as Connection, wallet: wallet as never, plan: plan() as never, maxRetries: 0 });
beforeEach(() => { signed.length = 0; wallet.signTransaction.mockClear(); });

describe("the compute limit of an engine transaction", () => {
  it.each([[4_000, 55_200], [45_000, 108_500], [300_000, 440_000]])("uses %i in the simulation: the limit is %i (a third and 50,000 more), out of one simulation", async (used, limit) => {
    const c = chain(async () => ({ err: null, unitsConsumed: used })); await send(c); expect(budget(signed[0]).limit).toBe(limit); expect(c.simulateTransaction).toHaveBeenCalledTimes(1);
  });
  it("a deposit pays about a twentieth of the priority fee it paid with the fixed limit", async () => {
    await send(chain(async () => ({ err: null, unitsConsumed: 4_000 }))); const b = budget(signed[0]); expect((b.limit * b.price) / (ENGINE_TX_COMPUTE_UNITS * b.price)).toBeLessThan(0.06);
  });
  it("the network does not answer the simulation: the old limit, so the transaction still goes through", async () => { await send(chain(async () => { throw new Error("429 Too Many Requests"); })); expect(budget(signed[0]).limit).toBe(ENGINE_TX_COMPUTE_UNITS); });
  it("the simulation is refused: the wallet is not asked", async () => {
    await expect(send(chain(async () => ({ err: { InstructionError: [2, { Custom: 106 }] } })))).rejects.toThrow(SimulationRefusal); expect(wallet.signTransaction).not.toHaveBeenCalled();
  });
});
