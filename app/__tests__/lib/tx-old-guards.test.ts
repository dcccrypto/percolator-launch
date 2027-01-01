// @vitest-environment node
// Sending transactions (lib/tx.ts): fees, error texts, wallet signing, confirmation and when to wait.
// Cases from pull request #3845, plus one for cancelling a confirmation wait.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import {
  SimulationRefusal,
  confirmSignatureByPolling,
  extractTxErrorMessage,
  isNotBroadcast,
  isWaitableRefusal,
  markNotBroadcast,
  signAllCompat,
} from "@/lib/tx";
import { WRAPPER_ERR } from "@/lib/wrapper-errors";
import { resolveDevnetProgramIds } from "@/lib/program-ids";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("priority fee", () => {
  // The result is cached module-wide for a while, so each case gets a fresh module.
  async function fresh() {
    vi.resetModules();
    return import("@/lib/tx");
  }
  const conn = (impl: () => Promise<unknown>) => ({ getRecentPrioritizationFees: vi.fn(impl) }) as any;

  it("a fee spike on the network cannot make a user pay more than ten times the usual fee", async () => {
    vi.stubEnv("NEXT_PUBLIC_PRIORITY_FEE", "1000");
    const tx = await fresh();
    expect(tx.priorityFeeFallback()).toBe(1000);
    const c = conn(async () => [{ slot: 1, prioritizationFee: 9e12 }]);
    const fee = await tx.getPriorityFee(c);
    expect(fee).toBe(10_000);
  });

  it("when the fee cannot be read the transaction still carries the usual fee, not zero", async () => {
    for (const impl of [async () => [], async () => [{ slot: 1, prioritizationFee: 0 }], async () => { throw new Error("rpc down"); }]) {
      const tx = await fresh();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(await tx.getPriorityFee(conn(impl))).toBe(tx.priorityFeeFallback());
    }
  });
});

describe("error texts", () => {
  it("an error that is only a string or number is still shown to the user", () => {
    expect(extractTxErrorMessage("boom")).toContain("boom");
    expect(extractTxErrorMessage(42)).toContain("42");
  });

  it("a failure before sending keeps its text and its not-sent mark", () => {
    expect(markNotBroadcast("plain").message).toBe("plain");
    expect(markNotBroadcast({ message: "obj msg" }).message).toContain("obj msg");
    const w = markNotBroadcast({ message: "obj msg" });
    expect(w).toBeInstanceOf(Error);
    expect(isNotBroadcast(w)).toBe(true);
  });
});

describe("signing several transactions", () => {
  const txs = [new Transaction(), new Transaction()];
  txs[0].recentBlockhash = "A";
  txs[1].recentBlockhash = "B";
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  it("a wallet that can sign all at once asks the user only once", async () => {
    const signAll = vi.fn(async (t: Transaction[]) => t);
    const signOne = vi.fn();
    expect(await signAllCompat({ signAllTransactions: signAll, signTransaction: signOne }, txs)).toBe(txs);
    expect(signAll).toHaveBeenCalledTimes(1);
    expect(signOne).not.toHaveBeenCalled();
  });

  it("a wallet that signs one at a time gets the transactions in order and returns them in order", async () => {
    const order: Transaction[] = [];
    const signOne = vi.fn(async (t: Transaction) => { order.push(t); return t; });
    const out = await signAllCompat({ signTransaction: signOne }, txs);
    expect(out[0]).toBe(txs[0]);
    expect(out[1]).toBe(txs[1]);
    expect(order[0]).toBe(txs[0]);
    expect(order[1]).toBe(txs[1]);
  });

  it("a wallet that cannot sign gives an error instead of unsigned transactions", async () => {
    await expect(signAllCompat({}, txs)).rejects.toThrow("does not support signAllTransactions or signTransaction");
  });
});

describe("confirmation", () => {
  it("the airdrop wait ends only after asking the chain about the signature", async () => {
    const conn = { getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })) } as any;
    await expect(confirmSignatureByPolling(conn, "sig")).resolves.toBeUndefined();
    expect(conn.getSignatureStatuses).toHaveBeenCalledWith(["sig"], expect.anything());
  });

  it("cancelling the wait for a confirmation stops the polling", async () => {
    const ac = new AbortController();
    let asked = 0;
    const conn = {
      getSignatureStatuses: vi.fn(async () => {
        if (++asked === 1) { ac.abort(); return { value: [null] }; }
        return { value: [{ confirmationStatus: "confirmed", err: null }] };
      }),
    } as any;
    await expect(confirmSignatureByPolling(conn, "sig", ac.signal)).rejects.toThrow("cancelled by user");
    expect(conn.getSignatureStatuses).toHaveBeenCalledTimes(1);
  });
});

describe("waiting for the market", () => {
  const ids = resolveDevnetProgramIds();
  const refusal = (programId: string | null, code: number | null) => {
    const r = new SimulationRefusal({ InstructionError: [0, { Custom: code ?? 0 }] });
    return Object.assign(r, { programId, code });
  };
  it("refusals that pass by themselves (a stale engine or price) make the app wait; others are shown at once", () => {
    expect(isWaitableRefusal(refusal(String(ids.wrapper), WRAPPER_ERR.EngineStale))).toBe(true);
    expect(isWaitableRefusal(refusal(String(ids.wrapper), 999_999))).toBe(false);
    expect(isWaitableRefusal(refusal(String(ids.matcher), 8002))).toBe(true);
    expect(isWaitableRefusal(refusal(String(ids.matcher), 8003))).toBe(true);
    expect(isWaitableRefusal(refusal(String(ids.matcher), 1))).toBe(false);
    expect(isWaitableRefusal(refusal(Keypair.generate().publicKey.toBase58(), 8002))).toBe(false);
    expect(isWaitableRefusal(refusal(String(ids.wrapper), null))).toBe(false);
    expect(isWaitableRefusal(new Error("nope"))).toBe(false);
  });
});
