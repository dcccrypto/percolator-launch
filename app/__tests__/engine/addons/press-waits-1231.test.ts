// @vitest-environment node
/** speed-1231: reads that a person waits for are made side by side, leave at once, and are not made twice. What is read and what is decided from it stays as it was. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, type Connection } from "@solana/web3.js";
import { HURRY_WINDOW_MS, createBatchRpc, hurry } from "@/lib/batchRpc";
import { landedSlot, pollConfirmation, sendTx } from "@/lib/tx";
import { planEnter } from "@/lib/engine/addons/seat/plans";
import { madePortfolio, readSeatView } from "@/lib/engine/addons/seat/read";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { resetRentCache } from "@/lib/engine/rent";

const k = () => Keypair.generate().publicKey, later = () => { let go!: () => void; const p = new Promise<void>((r) => { go = r; }); return { p, go }; }, turn = () => new Promise((r) => setTimeout(r, 5));
const pool = { program: k(), cfg: k(), percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() };

describe("the first deposit", () => {
  it("a balance below nothing for the address of a new seat is refused: nothing is put in front of the wallet", async () => {
    resetRentCache(); const paid = { programId: k(), keys: [], data: Buffer.alloc(0) };
    const ctx = { conn: { getAccountInfo: async () => null, getSlot: async () => 100, getBalance: async () => -5_000_000_000, getMinimumBalanceForRentExemption: async () => 1_000_000 }, lean: { client: { deposit: async () => [paid] }, quoteTokenAccount: async () => k() } } as never;
    await expect(planEnter({ ctx, pool, wallet: k(), amount: 5_000_000n, key: k() })).rejects.toThrow(/ask another node/);
  });
  it("the rent and the vault are read side by side, and the deposit goes into the account that the same transaction makes", async () => {
    resetRentCache(); const rent = later(), into: string[] = [], paid = { programId: k(), keys: [], data: Buffer.alloc(0) };
    const ctx = { conn: { getAccountInfo: async () => null, getSlot: async () => 100, getBalance: async () => 0, getMinimumBalanceForRentExemption: async () => { await rent.p; return 1_000_000; } }, lean: { client: { deposit: async (a: { portfolio: { toBase58(): string } }) => { into.push(a.portfolio.toBase58()); return [paid]; } }, quoteTokenAccount: async () => k() } } as never;
    const plan = planEnter({ ctx, pool, wallet: k(), amount: 5_000_000n, key: k() }); await turn(); expect(into).toHaveLength(1); rent.go();
    const p = await plan; expect(p.portfolio.toBase58()).toBe(into[0]); expect(p.instructions.at(-1)).toBe(paid); expect(p.signers.map((s) => s.publicKey.toBase58())).toEqual(into);
  });
  it("no money with it: the vault is not read", async () => {
    const deposit = vi.fn(), ctx = { conn: { getAccountInfo: async () => null, getSlot: async () => 100, getBalance: async () => 0, getMinimumBalanceForRentExemption: async () => 1_000_000 }, lean: { client: { deposit }, quoteTokenAccount: async () => k() } } as never;
    await planEnter({ ctx, pool, wallet: k(), amount: 0n, key: k() }); expect(deposit).not.toHaveBeenCalled();
  });
  it("the account it made is asked for with the first read of the seat", async () => {
    const wallet = k(), pf = k(), asked: string[][] = [], conn = { getMultipleAccountsInfoAndContext: async (keys: { toBase58(): string }[]) => { asked.push(keys.map((x) => x.toBase58())); return { context: { slot: 7 }, value: keys.map(() => null) }; } }, ctx = { conn, lean: { deployment: { programs: { percolator: pool.percolator } } } } as never;
    expect(await readSeatView(ctx, pool, wallet)).toBeNull(); madePortfolio(deriveSeat(pool.program, pool.cfg, wallet)[0], pf); expect(await readSeatView(ctx, pool, wallet)).toBeNull();
    expect(asked.map((a) => a.includes(pf.toBase58()))).toEqual([false, true]);
  });
});

describe("the queue of reads", () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it("leaves after a moment while a press waits, with all that was asked in one go; after it, and after a minute at most, the whole window stands again", async () => {
    vi.useFakeTimers(); const sent: number[] = []; vi.stubGlobal("fetch", vi.fn(async (_: string, o: { body: string }) => { const b = JSON.parse(o.body) as { id: number }[]; sent.push(b.length); return { ok: true, status: 200, headers: new Headers(), json: async () => b.map((x) => ({ jsonrpc: "2.0", id: x.id, result: 1 })) }; }));
    const q = createBatchRpc({ endpoint: "http://localhost/api/rpc", batchWindowMs: 100 }); let n = 0; const ask = () => void q.enqueue("getAccountInfo", [`a${n++}`]).catch(() => {});
    const calm = hurry(); ask(); ask(); await vi.advanceTimersByTimeAsync(HURRY_WINDOW_MS); expect(sent).toEqual([2]);
    calm(); ask(); await vi.advanceTimersByTimeAsync(99); expect(sent).toEqual([2]); await vi.advanceTimersByTimeAsync(1); expect(sent).toEqual([2, 1]);
    const one = hurry(), two = hurry(); one(); ask(); await vi.advanceTimersByTimeAsync(HURRY_WINDOW_MS); expect(sent).toEqual([2, 1, 1]); void two; // the other press still waits
    await vi.advanceTimersByTimeAsync(60_000); ask(); await vi.advanceTimersByTimeAsync(99); expect(sent).toEqual([2, 1, 1]);
  });
});

describe("the send path", () => {
  it("the slot that the status said is kept for a confirmed transaction, and for no other", async () => {
    const status = (v: object) => ({ getSignatureStatuses: async () => ({ value: [v] }), onSignature: () => 1, removeSignatureListener: async () => {} }) as unknown as Connection;
    await pollConfirmation(status({ err: null, confirmationStatus: "confirmed", slot: 4711 }), "good"); await expect(pollConfirmation(status({ err: { InstructionError: [0, { Custom: 1 }] }, confirmationStatus: "confirmed", slot: 4712 }), "bad")).rejects.toThrow(/failed/);
    expect([landedSlot("good"), landedSlot("bad"), landedSlot("never")]).toEqual([4711, undefined, undefined]);
  });
  it("the fee is asked for while the simulation runs, and a refusal of the simulation still comes before the wallet", async () => {
    const sim = later(), me = k(), fees = vi.fn(async () => []), sign = vi.fn();
    const conn = { rpcEndpoint: "http://localhost", getLatestBlockhash: async () => ({ blockhash: k().toBase58(), lastValidBlockHeight: 1 }), getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getBalance: async () => 1e9, getRecentPrioritizationFees: fees, simulateTransaction: async () => { await sim.p; return { value: { err: { InstructionError: [2, { Custom: 1025 }] }, logs: [] } }; } } as unknown as Connection;
    const sent = sendTx({ connection: conn, wallet: { publicKey: me, signTransaction: sign }, instructions: [SystemProgram.transfer({ fromPubkey: me, toPubkey: k(), lamports: 1 })], computeUnitsFromSim: { cap: 100_000 }, maxRetries: 0 }).catch((e: Error) => e);
    await vi.waitFor(() => expect(fees).toHaveBeenCalledTimes(1)); sim.go(); expect(String(await sent)).toMatch(/1025|simulation/i); expect(sign).not.toHaveBeenCalled();
  });
});
