/**
 * AUDIT premainnet-audit A-1 (MEDIUM/HIGH, money path): "Close position" sends the RAW basis as the NETTED trade quantity.
 * Core's NETTED trade works in EFFECTIVE (ADL-scaled) units: Kernels.lean tradeNettedCore closes min(qty, legCloseCapU64) where
 * legCloseCapU64 = min(oiSide, floor(rLeg * oiSide / rawSide)), and opens the surplus (qty - closed) as a FRESH position on the other side (mode 0).
 * So on an ADL-reduced side (oi < rawBasis) a close of rawBasis closes the effective size and opens (raw - effective) the other way, or reverts
 * on margin (107), and the user cannot close from the UI.
 * Expected: the close quantity never exceeds the position's effective size. Actual: it is rawSize. FAILS on 65785b45 (flows.ts closeFlow -> held.rawSize).
 */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { EngineAccount, EngineAdapter, EnginePlan } from "@/lib/engine/types";
import { closeFlow } from "@/lib/engine/flows";

const OWNER = Keypair.generate().publicKey, TOKEN = Keypair.generate().publicKey;
const ix = (tag: string) => new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.from(tag) });

describe("closeFlow on an ADL-reduced position", () => {
  it("never asks Core to close more than the effective size", async () => {
    const eff = 60_000_000n, raw = 100_000_000n; // adl factor 0.6: effective 60 units, raw basis 100
    let acct: EngineAccount | null = { address: Keypair.generate().publicKey, owner: OWNER, capital: 1_000n, lockedMargin: 0n, equity: 1_000n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: [{ marketId: "M", symbol: "M", side: "long", size: eff, rawSize: raw, notional: eff * 100n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] };
    const closeSizes: (bigint | undefined)[] = [];
    const f = {
      kind: "lean", capabilities: {}, findAccount: async () => acct, getAccount: async () => acct, quoteTokenAccount: async () => TOKEN,
      planClose: async (a: { size?: bigint }): Promise<EnginePlan> => { closeSizes.push(a.size); return { label: "close", instructions: [ix("close")], signers: [] }; },
      planRealizeFlat: async () => null, isTransientError: () => false, describeError: (c: number) => `e${c}`, explainError: () => "x",
    };
    const sender = async () => { acct = { ...acct!, positions: [] }; return "sig"; };
    await closeFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: sender as never, sleep: async () => {} }, { marketId: "M" });
    expect(closeSizes).toHaveLength(1);
    expect(closeSizes[0]! <= eff).toBe(true); // FAILS: 100000000n
  });
});
