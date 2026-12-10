// @vitest-environment node
/**
 * Part 1: the heal's simulation of the ORIGINAL list is the gate simulation (lib/tx.ts origGate / healDeps.simulateOriginal / the
 * `reused` gate step), so a send runs it once. Part 2: hand-off blockhash failure handling (refreshBlockhashBeforeHandoff, council
 * job910-4034 F5) and a wallet that holds the tx past expiry (sendTx re-sign: fresh blockhash + preSignCheck again).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import type { VersionedTransaction } from "@solana/web3.js";
import bs58 from "bs58";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { DEVNET_GENESIS_HASH } from "@/lib/v22/devnet-guard";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import { sendTx, SimulationRefusal } from "@/lib/tx";
import type { SelfHealResult } from "@/lib/self-heal";
import { resolveUserMessage } from "@/lib/limits/user-message";

const PROGRAM = new PublicKey("GnwdeQrAh4qzChJeVLrM21CXXWC1akjLH3DiijwzEEYZ");
const MARKET = new PublicKey("BPLPf1XT7HE9qKwAbf4cSqcDrV6VHJDS3FPeQ3GL7JPY");
const SIG = bs58.encode(new Uint8Array(64).fill(3));
const BH1 = "11111111111111111111111111111111";
const BH2 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const fixture = (name: string): Buffer =>
  Buffer.from(readFileSync(join(__dirname, "..", "fixtures", "v18-liveness", `${name}.b64`), "utf8").trim(), "base64");

type Sim = { value: { err: unknown; logs: string[]; unitsConsumed?: number } };
const hasRepair = (v: VersionedTransaction) => v.message.compiledInstructions.some((ix) => ix.data[0] === 89);
const lastIdx = (v: VersionedTransaction) => v.message.compiledInstructions.length - 1;
const stale = (v: VersionedTransaction) => ({ InstructionError: [lastIdx(v), { Custom: 19 }] });

function makeConn(simImpl: (v: VersionedTransaction, n: number) => Promise<Sim>) {
  let n = 0;
  const simulateTransaction = vi.fn(async (v: VersionedTransaction) => simImpl(v, n++));
  return {
    rpcEndpoint: "https://percolator-playground.vercel.app/api/rpc",
    getGenesisHash: vi.fn(async () => DEVNET_GENESIS_HASH),
    getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
    getBalance: vi.fn().mockResolvedValue(1_000_000_000),
    getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: BH1, lastValidBlockHeight: 10_000_000 }),
    getBlockHeight: vi.fn().mockResolvedValue(1),
    isBlockhashValid: vi.fn(async () => ({ context: { slot: 1 }, value: true })),
    getAccountInfoAndContext: vi.fn().mockResolvedValue({
      context: { slot: 505580400 },
      value: { data: fixture("paid-market-v18-lapsed"), owner: PROGRAM, lamports: 1, executable: false },
    }),
    simulateTransaction,
    sendRawTransaction: vi.fn().mockResolvedValue(SIG),
    getSignatureStatuses: vi.fn(async (sigs: string[]) => ({
      value: sigs.map((s) => (s === SIG ? { confirmationStatus: "confirmed", err: null } : null)),
    })),
  };
}
function makeWallet(seen: string[] = [], signed: Transaction[] = []) {
  const kp = Keypair.generate();
  return {
    signed,
    publicKey: kp.publicKey,
    signTransaction: vi.fn(async (tx: Transaction) => {
      seen.push(tx.recentBlockhash ?? "");
      tx.partialSign(kp);
      signed.push(tx);
      return tx;
    }),
  };
}
const tradeIx = () =>
  new TransactionInstruction({ programId: PROGRAM, keys: [{ pubkey: MARKET, isSigner: false, isWritable: true }], data: Buffer.from([10, 0, 0, 0]) });
const cuLimit = (tx: Transaction): number => {
  const ix = tx.instructions.find((i) => i.programId.toBase58() === "ComputeBudget111111111111111111111111111111" && i.data[0] === 2)!;
  return Buffer.from(ix.data).readUInt32LE(1);
};
// 100k consumed, cap 800k, margin 30% + 50k pad => 180k
const SIZING = { cap: 800_000 };

describe("Part 1: one simulation (heal original sim reused as the gate)", () => {
  beforeEach(() => { __setDevnetV22ForTest(false); });
  afterEach(() => { __setDevnetV22ForTest(null); });

  it("1a original green: simulateTransaction runs exactly once, CU limit sized from it", async () => {
    const conn = makeConn(async () => ({ value: { err: null, logs: [], unitsConsumed: 100_000 } }));
    const w = makeWallet();
    let heal: SelfHealResult | undefined;
    await sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnitsFromSim: SIZING,
      selfHeal: { programId: PROGRAM, market: MARKET }, onSelfHeal: (r) => { heal = r; } });
    expect(heal?.outcome).toBe("user-tx-ok"); // proves planSelfHeal reached the original-list verdict
    expect(conn.simulateTransaction).toHaveBeenCalledTimes(1);
    expect(cuLimit(w.signed[0])).toBe(180_000);
  });

  it("1b original fails repairably, healed passes: 3 simulations, the gate judges the healed list", async () => {
    const conn = makeConn(async (v) => (hasRepair(v)
      ? { value: { err: null, logs: [], unitsConsumed: 100_000 } }
      : { value: { err: stale(v), logs: [] } }));
    const w = makeWallet();
    let heal: SelfHealResult | undefined;
    await sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnitsFromSim: SIZING,
      selfHeal: { programId: PROGRAM, market: MARKET }, onSelfHeal: (r) => { heal = r; } });
    expect(heal?.outcome).toBe("repaired");
    const lists = conn.simulateTransaction.mock.calls.map((c) => hasRepair(c[0] as VersionedTransaction));
    expect(lists).toEqual([false, true, true]); // original, healed (heal), healed (gate)
    expect(w.signed[0].instructions.some((i) => i.data[0] === 89)).toBe(true);
    expect(cuLimit(w.signed[0])).toBe(180_000);
  });

  it("1c original fails NOT repairably: SimulationRefusal, wallet never asked; a refusal is never reused, the gate simulates again (2)", async () => {
    const conn = makeConn(async (v) => ({ value: { err: { InstructionError: [lastIdx(v), { Custom: 6000 }] }, logs: [] } }));
    const w = makeWallet();
    await expect(sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnitsFromSim: SIZING,
      selfHeal: { programId: PROGRAM, market: MARKET } })).rejects.toBeInstanceOf(SimulationRefusal);
    expect(w.signTransaction).not.toHaveBeenCalled();
    expect(conn.simulateTransaction).toHaveBeenCalledTimes(2);
  });

  it("1d without computeUnitsFromSim the heal simulates the original itself (heal, healed, presimulate)", async () => {
    const conn = makeConn(async (v) => ({ value: { err: hasRepair(v) ? null : stale(v), logs: [] } }));
    const w = makeWallet();
    let heal: SelfHealResult | undefined;
    await sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnits: 600_000,
      selfHeal: { programId: PROGRAM, market: MARKET }, onSelfHeal: (r) => { heal = r; } });
    expect(heal?.outcome).toBe("repaired");
    expect(conn.simulateTransaction).toHaveBeenCalledTimes(3);
    expect(w.signed[0].instructions.some((i) => i.data[0] === 89)).toBe(true);
    expect(cuLimit(w.signed[0])).toBe(heal!.computeUnits);
  });

  it("1e original simulation RPC fails: heal reports rpc-error, the gate re-simulates (not reusing the failure)", async () => {
    const conn = makeConn(async (_v, n) => {
      if (n === 0) throw new Error("fetch failed");
      return { value: { err: null, logs: [], unitsConsumed: 100_000 } };
    });
    const w = makeWallet();
    let heal: SelfHealResult | undefined;
    await sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnitsFromSim: SIZING,
      selfHeal: { programId: PROGRAM, market: MARKET }, onSelfHeal: (r) => { heal = r; } });
    expect(heal?.outcome).toBe("rpc-error");
    expect(conn.simulateTransaction).toHaveBeenCalledTimes(2);
    expect(cuLimit(w.signed[0])).toBe(180_000); // sized from the second (gate) simulation
  });

  it("1f a retry never reuses attempt 0's verdict: attempt 1 runs a NEW simulation", async () => {
    const conn = makeConn(async (_v, n) => ({ value: { err: null, logs: [], unitsConsumed: n === 0 ? 100_000 : 200_000 } }));
    conn.sendRawTransaction.mockRejectedValueOnce(new Error("Blockhash not found")).mockResolvedValue(SIG);
    const w = makeWallet();
    const outcomes: string[] = [];
    await sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnitsFromSim: SIZING,
      selfHeal: { programId: PROGRAM, market: MARKET }, onSelfHeal: (r) => { outcomes.push(r.outcome); } });
    expect(outcomes).toEqual(["user-tx-ok", "user-tx-ok"]);
    expect(conn.simulateTransaction).toHaveBeenCalledTimes(2);
    expect(w.signed).toHaveLength(2);
    expect(cuLimit(w.signed[0])).toBe(180_000);
    expect(cuLimit(w.signed[1])).toBe(310_000); // from the attempt-1 simulation (200k consumed)
  }, 15_000);

  it("1g attempt 1 re-plans from a fresh read: a stale attempt-0 origGate is not reused (kills deleting `origGate.p = null` in planHeal)", async () => {
    const conn = makeConn(async (_v, n) => ({ value: { err: null, logs: [], unitsConsumed: n === 0 ? 100_000 : 200_000 } }));
    // attempt 1 reads a healthy (non-lagging) market through the connection: no repair needed, so the heal does not simulate
    conn.getAccountInfoAndContext.mockResolvedValue({
      context: { slot: 505580400 },
      value: { data: fixture("pengu-market-v18-healthy"), owner: PROGRAM, lamports: 1, executable: false },
    });
    conn.sendRawTransaction.mockRejectedValueOnce(new Error("Blockhash not found")).mockResolvedValue(SIG);
    // the caller's snapshot is consumed once (attempt 0's plan), then null so attempt 1 falls back to the connection read
    let used = false;
    const marketBytes = vi.fn(() => {
      if (used) return null;
      used = true;
      return { data: new Uint8Array(fixture("paid-market-v18-lapsed")), slot: 505580400n };
    });
    const w = makeWallet();
    const outcomes: string[] = [];
    await sendTx({ connection: conn as never, wallet: w, instructions: [tradeIx()], computeUnitsFromSim: SIZING,
      selfHeal: { programId: PROGRAM, market: MARKET, marketBytes }, onSelfHeal: (r) => { outcomes.push(r.outcome); } });
    expect(outcomes).toEqual(["user-tx-ok", "no-repair-needed"]);
    expect(conn.getAccountInfoAndContext).toHaveBeenCalledTimes(1);
    expect(conn.simulateTransaction).toHaveBeenCalledTimes(2); // attempt 0 heal-as-gate, attempt 1 a NEW gate simulation
    expect(w.signed).toHaveLength(2);
    expect(cuLimit(w.signed[0])).toBe(180_000);
    expect(cuLimit(w.signed[1])).toBe(310_000);
  }, 15_000);
});

describe("Part 2: hand-off blockhash", () => {
  beforeEach(() => {
    __setDevnetV22ForTest(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date("2026-12-09T10:00:00Z"));
  });
  afterEach(() => { __setDevnetV22ForTest(null); vi.useRealTimers(); });

  const okSim = async (): Promise<Sim> => ({ value: { err: null, logs: [], unitsConsumed: 50_000 } });
  const ix = () => new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([1]) });
  /** getLatestBlockhash: 1st call BH1, 2nd call rejects, then BH2. */
  function failSecondFetch(c: ReturnType<typeof makeConn>) {
    let n = 0;
    c.getLatestBlockhash.mockImplementation(async () => {
      const i = n++;
      if (i === 1) throw new Error("rpc down");
      return { blockhash: i === 0 ? BH1 : BH2, lastValidBlockHeight: 10_000_000 };
    });
  }

  it("2a refresh fails and the blockhash is old: never signed stale, 'Blockhash not found ... Nothing was sent'", async () => {
    const c = makeConn(okSim); failSecondFetch(c);
    const seen: string[] = [];
    const w = makeWallet(seen);
    const preSignCheck = vi.fn(async () => { vi.setSystemTime(Date.now() + 25_000); });
    const p = sendTx({ connection: c as never, wallet: w, instructions: [ix()], preSignCheck, maxRetries: 0 });
    const assertion = expect(p).rejects.toSatisfy((e: Error) => /blockhash not found/i.test(e.message) && /nothing was sent/i.test(e.message));
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;
    expect(w.signTransaction).not.toHaveBeenCalled();
    expect(c.sendRawTransaction).not.toHaveBeenCalled();
  });

  it("2a' with a retry left, the wallet only ever sees the fresh blockhash", async () => {
    const c = makeConn(okSim); failSecondFetch(c);
    const seen: string[] = [];
    const w = makeWallet(seen);
    let calls = 0;
    const preSignCheck = vi.fn(async () => { if (calls++ === 0) vi.setSystemTime(Date.now() + 25_000); });
    const p = sendTx({ connection: c as never, wallet: w, instructions: [ix()], preSignCheck });
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
    expect(seen).toEqual([BH2]);
    expect(seen).not.toContain(BH1);
  });

  it("2b refresh fails while the blockhash is only 10 s old: fail closed, the wallet is not handed the cached one, user line is 'network slow, nothing was sent'", async () => {
    const c = makeConn(okSim); failSecondFetch(c);
    const seen: string[] = [];
    const w = makeWallet(seen);
    const preSignCheck = vi.fn(async () => { vi.setSystemTime(Date.now() + 10_000); });
    const p = sendTx({ connection: c as never, wallet: w, instructions: [ix()], preSignCheck, maxRetries: 0 });
    let caught: unknown = null;
    const assertion = p.catch((e) => { caught = e; });
    await vi.advanceTimersByTimeAsync(3_000);
    await assertion;
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toMatch(/nothing was sent/i);
    expect(resolveUserMessage(caught, { action: "trade" } as never).body).toMatch(/nothing was sent/i);
    expect(seen).toEqual([]);
    expect(w.signTransaction).not.toHaveBeenCalled();
    expect(c.sendRawTransaction).not.toHaveBeenCalled();
    expect(c.getLatestBlockhash).toHaveBeenCalledTimes(2); // the refresh was attempted and failed
  });

  it("2c wallet holds the tx past expiry: re-sign fetches a NEW blockhash and runs preSignCheck again", async () => {
    const c = makeConn(okSim);
    let n = 0;
    c.getLatestBlockhash.mockImplementation(async () => ({ blockhash: n++ === 0 ? BH1 : BH2, lastValidBlockHeight: 10_000_000 }));
    c.sendRawTransaction.mockRejectedValueOnce(new Error("Blockhash not found")).mockResolvedValue(SIG);
    const seen: string[] = [];
    const kp = Keypair.generate();
    const w = {
      publicKey: kp.publicKey,
      signTransaction: vi.fn(async (tx: Transaction) => {
        seen.push(tx.recentBlockhash ?? "");
        if (seen.length === 1) await new Promise((r) => setTimeout(r, 70_000)); // the user dawdles in the popup
        tx.partialSign(kp);
        return tx;
      }),
    };
    const preSignCheck = vi.fn(async () => {});
    const p = sendTx({ connection: c as never, wallet: w, instructions: [ix()], preSignCheck });
    await vi.advanceTimersByTimeAsync(80_000);
    await expect(p).resolves.toBe(SIG);
    expect(preSignCheck).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([BH1, BH2]);
    expect(c.sendRawTransaction).toHaveBeenCalledTimes(2);
  });
});
