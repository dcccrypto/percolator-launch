// @vitest-environment node
/**
 * The SOL check of a press only advises. It is not waited for longer than ANSWER_MS, and before it says "too little" it asks once more, for an answer no older than the test run.
 * A test run that is refused for the lack of SOL, with the SOL there by now, is run once more. What is signed is built as before.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import { sendTx, SimulationRefusal } from "@/lib/tx";
import { ANSWER_MS } from "@/lib/engine/within";

const ENOUGH = 5e9, SLOT = 77;
const ran = () => ({ context: { slot: SLOT }, value: { err: null, logs: [] as string[], unitsConsumed: 1_000 } });
const refused = (err: unknown, ...logs: string[]) => ({ context: { slot: SLOT }, value: { err, logs, unitsConsumed: 1_000 } });
const noSol = () => refused({ InstructionError: [0, { Custom: 1 }] }, "Transfer: insufficient lamports 0, need 2000000");
const otherRefusal = () => refused({ InstructionError: [0, { Custom: 6 }] }, "Program log: price moved");
const silent = <T,>() => new Promise<T>(() => {});
const behind = () => new Error("failed to get balance of account x: SolanaJSONRPCError: Minimum context slot has not been reached");

type Ask = { minContextSlot?: number } | undefined;
function press(o: {
  balance: (nth: number, ask: Ask) => Promise<number>;
  sim?: (nth: number) => unknown;
  blockhash?: () => Promise<unknown>;
  /** the transaction opens an account, so its rent is part of what is needed */
  rent?: boolean;
  sized?: boolean;
}) {
  const kp = Keypair.generate(), to = Keypair.generate();
  let reads = 0, runs = 0;
  const conn = {
    rpcEndpoint: "https://api.devnet.solana.com",
    getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
    getBalance: vi.fn((_who: unknown, ask?: Ask) => o.balance(++reads, ask)),
    getLatestBlockhash: vi.fn(o.blockhash ?? (async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1e7 }))),
    getBlockHeight: vi.fn().mockResolvedValue(1),
    simulateTransaction: vi.fn(async () => (o.sim ?? ran)(++runs)),
  };
  // the wallet's window is closed by the person: nothing is sent
  const wallet = { publicKey: kp.publicKey, signTransaction: vi.fn(async (_tx: Transaction): Promise<Transaction> => { throw new Error("User rejected the request."); }) };
  const ix = o.rent
    ? SystemProgram.createAccount({ fromPubkey: kp.publicKey, newAccountPubkey: to.publicKey, lamports: 2_000_000, space: 0, programId: SystemProgram.programId })
    : SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: to.publicKey, lamports: 1 });
  const done = sendTx({ connection: conn as never, wallet, instructions: [ix], ...(o.sized === false ? {} : { computeUnitsFromSim: { cap: 400_000 } }), maxRetries: 0 }).then(() => null, (e: unknown) => e as Error);
  const asked = () => wallet.signTransaction.mock.calls.length;
  return { conn, wallet, done, asked };
}
/** a node behind the app's RPC proxy: the same question gets the same answer again, a question that names a slot is another question */
function proxied(holds: () => number) {
  const kept = new Map<string, number>();
  return async (_nth: number, ask: Ask) => { const q = JSON.stringify(ask ?? null); if (!kept.has(q)) kept.set(q, holds()); return kept.get(q)!; };
}

afterEach(() => vi.useRealTimers());

describe("SOL that arrives while the test run is out", () => {
  it("is counted: the wallet is asked, and the second question names the slot of the test run", async () => {
    let sol = 0;
    const s = press({ balance: proxied(() => sol), sim: () => { sol = ENOUGH; return ran(); } });
    await s.done;
    expect(s.asked()).toBe(1);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(2);
    expect(s.conn.getBalance.mock.calls[1][1]).toEqual({ commitment: "confirmed", minContextSlot: SLOT });
  });

  it.each([
    ["for the rent", noSol()],
    ["for a payer with no account yet", refused("AccountNotFound")],
    ["for the fee", refused("InsufficientFundsForFee")],
    ["for the rent of an account", refused({ InsufficientFundsForRent: { account_index: 0 } })],
  ])("a first trade that the test run refused %s is run once more and goes on", async (_what, answer) => {
    let sol = 0;
    const s = press({ rent: true, balance: proxied(() => sol), sim: (n) => { sol = ENOUGH; return n === 1 ? answer : ran(); } });
    await s.done;
    expect(s.asked()).toBe(1);
    expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(2);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(2);
  });

  it("one more run and no third: its answer stands", async () => {
    const s = press({ rent: true, balance: async () => ENOUGH, sim: () => noSol() });
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(2);
    expect(s.asked()).toBe(0);
  });

  it("the second run gets no answer: the refusal of the first stands and the wallet stays shut", async () => {
    const s = press({ rent: true, balance: async () => ENOUGH, sim: (n) => { if (n > 1) throw new Error("429"); return noSol(); } });
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.asked()).toBe(0);
  });

  it("with no balance to go by there is no second run", async () => {
    const s = press({ rent: true, balance: async () => { throw new Error("node down"); }, sim: () => noSol() });
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(1);
  });

  it("a test run refused for something else is not run again", async () => {
    const s = press({ rent: true, balance: async () => ENOUGH, sim: () => otherRefusal() });
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
  });
});

describe("a wallet that is short of SOL", () => {
  it("is told how much to add before the wallet opens, after the second answer", async () => {
    const s = press({ balance: async () => 0 });
    expect((await s.done)!.message).toMatch(/Insufficient SOL.*Please add at least [\d.]+ SOL/);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(2);
    expect(s.asked()).toBe(0);
  });

  it("is told the same for the rent of a first trade, with one test run", async () => {
    const s = press({ rent: true, balance: async () => 0, sim: () => noSol() });
    expect((await s.done)!.message).toMatch(/Insufficient SOL for transaction fees and account rent.*Please add at least/);
    expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(s.asked()).toBe(0);
  });

  it("one with enough is asked once", async () => {
    const s = press({ balance: async () => ENOUGH });
    await s.done;
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
    expect(s.asked()).toBe(1);
  });
});

describe("the first answer did not come", () => {
  const failsThen = (later: () => Promise<number>) => async (nth: number) => { if (nth === 1) throw new Error("node down"); return later(); };

  it("a test run refused for missing rent asks again and says how much to add", async () => {
    const s = press({ rent: true, balance: failsThen(async () => 0), sim: () => noSol() });
    expect((await s.done)!.message).toMatch(/Please add at least [\d.]+ SOL/);
    expect(s.asked()).toBe(0);
  });

  it("and when the second does not come either, the refusal of the test run is said", async () => {
    const s = press({ rent: true, balance: async () => { throw new Error("node down"); }, sim: () => noSol() });
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.asked()).toBe(0);
  });

  it("after a test run that passed it holds nothing up and is not asked again", async () => {
    const s = press({ balance: failsThen(async () => 0) });
    await s.done;
    expect(s.asked()).toBe(1);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
  });
});

describe("a node that has not reached the slot of the test run", () => {
  const short = (later: () => Promise<number>) => async (nth: number) => (nth === 1 ? 0 : later());

  it("is asked once more a slot later", async () => {
    let n = 0;
    const s = press({ balance: short(async () => { if (++n === 1) throw behind(); return ENOUGH; }) });
    await s.done;
    expect(s.asked()).toBe(1);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(3);
  });

  it("still behind: the first answer stands", async () => {
    const s = press({ balance: short(async () => { throw behind(); }) });
    expect((await s.done)!.message).toMatch(/Insufficient SOL/);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(3);
  });

  it("any other failure is not asked a third time, and the first answer stands", async () => {
    const s = press({ balance: short(async () => { throw new Error("429"); }) });
    expect((await s.done)!.message).toMatch(/Insufficient SOL/);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(2);
  });
});

describe("a balance that never answers", () => {
  it.each([["sized by the test run", true], ["with a fixed size", false]])("holds a press %s for ANSWER_MS and no longer", async (_what, sized) => {
    vi.useFakeTimers();
    const s = press({ balance: () => silent<number>(), sized });
    await vi.advanceTimersByTimeAsync(ANSWER_MS - 100);
    expect(s.asked()).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(s.asked()).toBe(1);
    await s.done;
  });

  it("as the second answer: the first one stands after ANSWER_MS", async () => {
    vi.useFakeTimers();
    const s = press({ balance: (nth) => (nth === 1 ? Promise.resolve(0) : silent<number>()) });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 100);
    expect((await s.done)!.message).toMatch(/Insufficient SOL/);
    expect(s.asked()).toBe(0);
  });

  it("as the first answer for a refused first trade: it is asked again and the sum is said", async () => {
    vi.useFakeTimers();
    const s = press({ rent: true, balance: (nth) => (nth === 1 ? silent<number>() : Promise.resolve(0)), sim: () => noSol() });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 100);
    expect((await s.done)!.message).toMatch(/Please add at least/);
  });
});

describe("a press that ends while a read is still open", () => {
  let hours = 0;
  /** rejections that nobody was listening for, while `run` ran */
  async function unheard(run: () => Promise<unknown>) {
    const seen: unknown[] = [], on = (e: unknown) => { seen.push(e); };
    // past the life of a blockhash that an earlier test or try has left behind, so that this press reads its own
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + ++hours * 3_600_000);
    process.on("unhandledRejection", on);
    try { await run(); await new Promise((r) => setTimeout(r, 80)); } finally { process.off("unhandledRejection", on); }
    return seen;
  }
  const slow = <T,>(f: () => T) => () => new Promise<T>((ok, no) => setTimeout(() => { try { ok(f()); } catch (e) { no(e); } }, 30));

  it("too little SOL while the blockhash is slow: said once, and nothing is left unheard", async () => {
    let said: Error | null = null, read: unknown;
    expect(await unheard(async () => {
      const s = press({ balance: async () => 0, blockhash: slow(() => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1e7 })) });
      said = await s.done; read = s.conn.getLatestBlockhash.mock.calls.length;
    })).toEqual([]);
    expect(said!.message).toMatch(/Insufficient SOL/);
    expect(read).toBe(1);
  });

  it("a refused test run while the blockhash read fails: nothing is left unheard", async () => {
    let said: Error | null = null, read: unknown;
    expect(await unheard(async () => {
      const s = press({ balance: async () => ENOUGH, sim: () => otherRefusal(), blockhash: slow((): never => { throw new Error("no blockhash"); }) });
      said = await s.done; read = s.conn.getLatestBlockhash.mock.calls.length;
    })).toEqual([]);
    expect(said!).toBeInstanceOf(SimulationRefusal);
    expect(read).toBe(1);
  });
});

describe("how long a press waits", () => {
  const later = <T,>(ms: number, value: () => T) => new Promise<T>((ok, no) => setTimeout(() => { try { ok(value()); } catch (e) { no(e); } }, ms));
  /** what the press has said by now */
  const byNow = (p: Promise<Error | null>) => Promise.race([p, Promise.resolve("still busy" as const)]);

  it("a second test run that never answers: the refusal of the first is said after ANSWER_MS", async () => {
    vi.useFakeTimers();
    const s = press({ rent: true, balance: async () => ENOUGH, sim: (n) => (n === 1 ? noSol() : silent()) });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 100);
    expect(await byNow(s.done)).toBeInstanceOf(SimulationRefusal);
    expect(s.asked()).toBe(0);
  });

  it("no first balance and a second that never answers: the refusal is said after ANSWER_MS", async () => {
    vi.useFakeTimers();
    const s = press({ rent: true, balance: async (n) => { if (n === 1) throw new Error("node down"); return silent<number>(); }, sim: () => noSol() });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 100);
    expect(await byNow(s.done)).toBeInstanceOf(SimulationRefusal);
  });

  it("a node that says late that it is behind and then nothing: one ANSWER_MS for the whole second question", async () => {
    vi.useFakeTimers();
    const s = press({ balance: async (n) => (n === 1 ? 0 : n === 2 ? later<number>(ANSWER_MS - 1_000, () => { throw behind(); }) : silent<number>()) });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 100);
    expect(((await byNow(s.done)) as Error).message).toMatch(/Insufficient SOL/);
  });

  it("a first balance that is in by the time the test run is, is counted however long it took", async () => {
    vi.useFakeTimers();
    const s = press({ balance: async (n) => (n === 1 ? later(ANSWER_MS + 1_000, () => 0) : 0), sim: () => later(ANSWER_MS + 2_000, ran) });
    await vi.advanceTimersByTimeAsync(ANSWER_MS + 2_100);
    expect(((await byNow(s.done)) as Error).message).toMatch(/Insufficient SOL/);
    expect(s.asked()).toBe(0);
  });

  it("no first balance and a refusal that is not about SOL: the balance is not asked again", async () => {
    const s = press({ rent: true, balance: async () => { throw new Error("node down"); }, sim: () => otherRefusal() });
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
  });

  it("after a second run the wallet gets the compute limit of that run", async () => {
    const units = (n: number) => ({ context: { slot: SLOT }, value: { err: null, logs: [] as string[], unitsConsumed: n } });
    const limitOf = (s: ReturnType<typeof press>) => Buffer.from(s.wallet.signTransaction.mock.calls[0][0].instructions[1].data).toString("hex");
    const again = press({ rent: true, balance: async () => ENOUGH, sim: (n) => (n === 1 ? noSol() : units(200_000)) });
    const once = press({ rent: true, balance: async () => ENOUGH, sim: () => units(200_000) });
    await Promise.all([again.done, once.done]);
    expect(limitOf(again)).toBe(limitOf(once));
  });
});
