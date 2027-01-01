// @vitest-environment node
/**
 * Between a press and the wallet's window, reads that need nothing from each other go out together: the payer's balance beside the test run of the transaction, and what a new account
 * needs beside the look for an account. What is compared, what is signed and what the chain decides are as they were.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/seat/read")>()), readSeat: vi.fn() }));

import { sendTx, SimulationRefusal } from "@/lib/tx";
import { planEnter } from "@/lib/engine/addons/seat/plans";
import { readSeat } from "@/lib/engine/addons/seat/read";

const pk = () => Keypair.generate().publicKey;
/** everything that can run without an answer from the node has run */
const settled = () => new Promise((r) => setTimeout(r, 20));
function later<T>() { let yes!: (v: T) => void, no!: (e: unknown) => void; const promise = new Promise<T>((a, b) => { yes = a; no = b; }); return { promise, yes, no }; }

describe("the balance is read beside the test run", () => {
  const RAN = { value: { err: null, logs: [], unitsConsumed: 1_000 } }, REFUSED = { value: { err: { InstructionError: [0, { Custom: 1 }] }, logs: [], unitsConsumed: 1_000 } };
  function send(getBalance: () => Promise<number>, sim: () => Promise<unknown>) {
    const kp = Keypair.generate();
    const conn = {
      rpcEndpoint: "https://api.devnet.solana.com",
      getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
      getBalance: vi.fn(getBalance),
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1e7 }),
      getBlockHeight: vi.fn().mockResolvedValue(1),
      simulateTransaction: vi.fn(sim),
    };
    // the wallet's window is closed by the person: nothing is sent
    const wallet = { publicKey: kp.publicKey, signTransaction: vi.fn(async (_tx: Transaction): Promise<Transaction> => { throw new Error("User rejected the request."); }) };
    const done = sendTx({ connection: conn as never, wallet, instructions: [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: pk(), lamports: 1 })], computeUnitsFromSim: { cap: 400_000 }, maxRetries: 0 }).catch((e: unknown) => e as Error);
    return { conn, wallet, done };
  }

  it("is asked while the test run is still out, and the wallet is not asked before the test run has answered", async () => {
    const sim = later<unknown>(), s = send(async () => 5e9, () => sim.promise);
    await settled();
    expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
    expect(s.wallet.signTransaction).not.toHaveBeenCalled();
    sim.yes(RAN); await s.done;
    expect(s.wallet.signTransaction).toHaveBeenCalledTimes(1);
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
  });

  it("too little SOL is still said before the wallet is asked", async () => {
    const s = send(async () => 0, async () => RAN), e = (await s.done) as Error;
    expect(e.message).toMatch(/Insufficient SOL for transaction fees/);
    expect(s.wallet.signTransaction).not.toHaveBeenCalled();
  });

  it("a balance that cannot be read still holds nothing up", async () => {
    const sim = later<unknown>(), s = send(async () => { throw new Error("node down"); }, () => sim.promise);
    await settled(); // the read has failed before anybody looks at it
    sim.yes(RAN); await s.done;
    expect(s.wallet.signTransaction).toHaveBeenCalledTimes(1);
  });

  it("a test run that refuses is still the answer, whatever became of the balance", async () => {
    const s = send(async () => { throw new Error("node down"); }, async () => REFUSED);
    expect(await s.done).toBeInstanceOf(SimulationRefusal);
    expect(s.wallet.signTransaction).not.toHaveBeenCalled();
  });
});

describe("where the page shows no account, what a new one needs is read beside the look for one", () => {
  afterEach(() => vi.mocked(readSeat).mockReset());
  type Look = Awaited<ReturnType<typeof readSeat>>;
  // one market and one wallet for every plan, so that two plans can be told apart by what they hold and by nothing else
  const wallet = pk(), depositIx = pk(), pool = { program: pk(), cfg: pk(), percolator: pk(), dex: pk(), market: pk(), lpPortfolio: pk(), rcPda: pk() };
  function plan(fresh: boolean | undefined, over: { balance?: () => Promise<number>; deposit?: (to: unknown) => Promise<TransactionInstruction[]> } = {}) {
    const look = later<Look>();
    vi.mocked(readSeat).mockImplementation(() => look.promise);
    const conn = {
      getSlot: vi.fn(async () => 1_000),
      getBalance: vi.fn(over.balance ?? (async () => 0)),
      getMinimumBalanceForRentExemption: vi.fn(async (n: number) => (n + 128) * 2_575),
    };
    const deposit = vi.fn(over.deposit ?? (async (a: unknown) => [new TransactionInstruction({ programId: depositIx, data: Buffer.from([3]), keys: [{ pubkey: (a as { portfolio: ReturnType<typeof pk> }).portfolio, isSigner: false, isWritable: true }] })]));
    const ctx = { conn, lean: { client: { deposit }, quoteTokenAccount: async () => pk() } };
    const made = planEnter({ ctx: ctx as never, pool: pool as never, wallet, amount: 5n, ...(fresh === undefined ? {} : { fresh }) });
    const result = made.then((p) => p, (e: unknown) => e as Error);
    return { conn, deposit, depositIx, look, result };
  }
  const none: Look = { address: pk(), seat: null } as never;
  const shape = (p: { instructions: TransactionInstruction[] }) => p.instructions.map((i) => [i.data.toString("hex"), i.keys.length]);

  it("the address's balance and the deposit are asked while the look is still out", async () => {
    const s = plan(true);
    await settled();
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
    expect(s.deposit).toHaveBeenCalledTimes(1);
    s.look.yes(none); await s.result;
    expect(s.conn.getBalance).toHaveBeenCalledTimes(1);
    expect(s.deposit).toHaveBeenCalledTimes(1);
  });

  it("the new account's plan is the same with and without the word, and the deposit goes into the account that signs", async () => {
    const a = plan(true); a.look.yes(none); const early = (await a.result) as Exclude<Awaited<typeof a.result>, Error>;
    const b = plan(false); b.look.yes(none); const after = (await b.result) as Exclude<Awaited<typeof b.result>, Error>;
    expect(early.label).toBe("open your account here");
    expect(shape(early)).toEqual(shape(after));
    expect(early.signers).toHaveLength(1);
    const dep = early.instructions.find((i) => i.programId.equals(a.depositIx))!;
    expect(dep.keys[0].pubkey.equals(early.signers[0].publicKey)).toBe(true);
    expect(early.portfolio.equals(early.signers[0].publicKey)).toBe(true);
  });

  it("without the word nothing of a new account is read before the look has answered", async () => {
    const s = plan(undefined);
    await settled();
    expect(s.conn.getBalance).not.toHaveBeenCalled();
    expect(s.deposit).not.toHaveBeenCalled();
    s.look.yes(none); await s.result;
    expect(s.deposit).toHaveBeenCalledTimes(1);
  });

  it("the account is there after all: the money goes into it, no second account is opened, and a failed early read is nobody's", async () => {
    const portfolio = pk(), s = plan(true, { balance: async () => { throw new Error("node down"); } });
    await settled();
    s.look.yes({ address: pk(), seat: { portfolio, keys: [] } } as never);
    const p = (await s.result) as Exclude<Awaited<typeof s.result>, Error>;
    expect(p.label).toBe("deposit");
    expect(p.signers).toEqual([]);
    expect(p.portfolio.equals(portfolio)).toBe(true);
    expect(p.instructions).toHaveLength(1);
    expect(p.instructions[0].keys[0].pubkey.equals(portfolio)).toBe(true);
  });

  it("a new account and a read that fails: the press is refused with that error", async () => {
    const s = plan(true, { deposit: async () => { throw new Error("no vault"); } });
    await settled();
    s.look.yes(none);
    expect(((await s.result) as Error).message).toBe("no vault");
  });

  it("the look itself fails: that is the error", async () => {
    const s = plan(true, { balance: async () => { throw new Error("node down"); } });
    await settled();
    s.look.no(new Error("seat unread"));
    expect(((await s.result) as Error).message).toBe("seat unread");
  });
});
