// @vitest-environment node
/**
 * J10: the blockhash is never part of a prefetched snapshot. On the v2.2 fast path sendTx fetches it per attempt and, when it is older than
 * HANDOFF_BLOCKHASH_MAX_AGE_MS (5 s) at hand-off, replaces it right before wallet.signTransaction (refreshBlockhashBeforeHandoff).
 * The aging here comes from the order's own pre-sign check (fastPreSign) taking a long time, which is exactly what a slow busy-side re-read does.
 * Kills: removing the `refreshBlockhashBeforeHandoff` call before signTransaction (the wallet is then handed a 6 s-old blockhash), or its age bound.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { DEVNET_GENESIS_HASH } from "@/lib/v22/devnet-guard";

vi.mock("@/lib/config", () => ({
  getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }),
  getNetwork: () => "devnet",
}));

import { sendTx, HANDOFF_BLOCKHASH_MAX_AGE_MS, refreshBlockhashBeforeHandoff } from "@/lib/tx";

const BH1 = "11111111111111111111111111111111";
const BH2 = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM";
const SIG = bs58.encode(new Uint8Array(64).fill(7));

function conn() {
  let n = 0;
  return {
    rpcEndpoint: "https://percolator-playground.vercel.app/api/rpc",
    getGenesisHash: vi.fn(async () => DEVNET_GENESIS_HASH),
    getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
    getBalance: vi.fn().mockResolvedValue(1_000_000_000),
    getLatestBlockhash: vi.fn(async () => ({ blockhash: n++ === 0 ? BH1 : BH2, lastValidBlockHeight: 10_000_000 })),
    getBlockHeight: vi.fn().mockResolvedValue(1),
    isBlockhashValid: vi.fn(async () => ({ context: { slot: 1 }, value: true })),
    simulateTransaction: vi.fn(async () => ({ value: { err: null, logs: [], unitsConsumed: 50_000 } })),
    sendRawTransaction: vi.fn(async () => SIG),
    getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })),
  };
}
function wallet(seen: string[]) {
  const kp = Keypair.generate();
  return {
    publicKey: kp.publicKey,
    signTransaction: vi.fn(async (tx: Transaction) => { seen.push(tx.recentBlockhash ?? ""); tx.partialSign(kp); return tx; }),
  };
}
const ix = () => new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([1]) });

describe("sendTx hand-off blockhash (fast path: preSignCheck + selfHeal.marketBytes supplied by the caller)", () => {
  beforeEach(() => { __setDevnetV22ForTest(true); vi.useFakeTimers({ shouldAdvanceTime: true }); vi.setSystemTime(new Date("2026-12-09T10:00:00Z")); });
  afterEach(() => { __setDevnetV22ForTest(null); vi.useRealTimers(); });

  it("constant: 5 s", () => { expect(HANDOFF_BLOCKHASH_MAX_AGE_MS).toBe(5_000); });

  it("the pre-sign check takes 6 s: the wallet is handed a REFRESHED blockhash, not the one fetched at the start of the attempt", async () => {
    const c = conn(); const seen: string[] = [];
    const w = wallet(seen);
    const preSignCheck = vi.fn(async () => { vi.setSystemTime(Date.now() + 6_000); });
    const p = sendTx({ connection: c as never, wallet: w, instructions: [ix()], preSignCheck });
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    expect(preSignCheck).toHaveBeenCalledTimes(1);
    expect(seen).toEqual([BH2]);
    expect(c.getLatestBlockhash).toHaveBeenCalledTimes(2);
  });
  it("control: the pre-sign check is quick: the first blockhash is signed, no extra fetch", async () => {
    const c = conn(); const seen: string[] = [];
    const w = wallet(seen);
    const p = sendTx({ connection: c as never, wallet: w, instructions: [ix()], preSignCheck: async () => {} });
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    expect(seen).toEqual([BH1]);
    expect(c.getLatestBlockhash).toHaveBeenCalledTimes(1);
  });
  it("refreshBlockhashBeforeHandoff: replaces a blockhash older than 5 s on the tx, leaves a younger one", async () => {
    const c = conn();
    const tx = { recentBlockhash: undefined as string | undefined };
    // seed the cache through a send, then age it
    const seen: string[] = [];
    const p = sendTx({ connection: c as never, wallet: wallet(seen), instructions: [ix()] });
    await vi.advanceTimersByTimeAsync(2_000);
    await p;
    tx.recentBlockhash = seen[0];
    expect(await refreshBlockhashBeforeHandoff(c as never, tx, Date.now())).toBe(false);
    expect(await refreshBlockhashBeforeHandoff(c as never, tx, Date.now() + HANDOFF_BLOCKHASH_MAX_AGE_MS + 1_000)).toBe(true);
    expect(tx.recentBlockhash).toBe(BH2);
  });
});
