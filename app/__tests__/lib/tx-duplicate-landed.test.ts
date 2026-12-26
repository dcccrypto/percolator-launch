// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { __setEngineForTest } from "../../lib/engine/config";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { freshenIfDuplicateOfLanded, rememberLanded, __resetLandedForTest } from "../../lib/tx";

const payer = Keypair.generate().publicKey;
const mk = (bh: string, data = [1]) => {
  const t = new Transaction({ feePayer: payer, recentBlockhash: bh });
  t.add(new TransactionInstruction({ programId: PublicKey.default, keys: [{ pubkey: payer, isSigner: true, isWritable: true }], data: Buffer.from(data) }));
  return t;
};
const BH = (c: string) => c.repeat(44).slice(0, 44);

describe("a second identical transaction must not be a replay of the first (silent AlreadyProcessed), Lean engine", () => {
  beforeEach(() => __setEngineForTest("lean"));
  afterEach(() => __setEngineForTest(null));
  it("takes a different blockhash when the same instructions already landed with the cached blockhash", async () => {
    __resetLandedForTest();
    rememberLanded(mk(BH("A")));
    const second = mk(BH("A"));
    const conn = { getLatestBlockhash: vi.fn().mockResolvedValueOnce({ blockhash: BH("A"), lastValidBlockHeight: 1 }).mockResolvedValue({ blockhash: BH("B"), lastValidBlockHeight: 2 }) };
    await freshenIfDuplicateOfLanded(conn as never, second, { sleep: async () => {}, attempts: 5 });
    expect(second.recentBlockhash).toBe(BH("B"));
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(2);
  });
  it("leaves a transaction alone when nothing identical landed (different data or different blockhash)", async () => {
    __resetLandedForTest();
    rememberLanded(mk(BH("A")));
    const conn = { getLatestBlockhash: vi.fn() };
    const a = mk(BH("A"), [2]), b = mk(BH("C"));
    await freshenIfDuplicateOfLanded(conn as never, a, { sleep: async () => {} });
    await freshenIfDuplicateOfLanded(conn as never, b, { sleep: async () => {} });
    expect(a.recentBlockhash).toBe(BH("A")); expect(b.recentBlockhash).toBe(BH("C"));
    expect(conn.getLatestBlockhash).not.toHaveBeenCalled();
  });
  it("gives up after its attempts instead of looping when the cluster keeps returning the same blockhash", async () => {
    __resetLandedForTest();
    rememberLanded(mk(BH("A")));
    const t = mk(BH("A"));
    const conn = { getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: BH("A"), lastValidBlockHeight: 1 }) };
    await expect(freshenIfDuplicateOfLanded(conn as never, t, { sleep: async () => {}, attempts: 3 })).rejects.toThrow(/nothing was sent/); // the same bytes would read as done
    expect(conn.getLatestBlockhash).toHaveBeenCalledTimes(3);
  });
});

describe("default (rust) engine: the send path is untouched", () => {
  it("never remembers or re-times a transaction (no extra blockhash call)", async () => {
    __setEngineForTest("rust");
    try {
      __resetLandedForTest();
      rememberLanded(mk(BH("A")));
      const second = mk(BH("A"));
      const conn = { getLatestBlockhash: vi.fn() };
      await freshenIfDuplicateOfLanded(conn as never, second, { sleep: async () => {} });
      expect(second.recentBlockhash).toBe(BH("A"));
      expect(conn.getLatestBlockhash).not.toHaveBeenCalled();
    } finally { __setEngineForTest(null); }
  });
});
