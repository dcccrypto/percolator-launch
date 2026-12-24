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

const eff = 60_000_000n, raw = 100_000_000n; // adl factor 0.6: effective 60 units, raw basis 100
describe("closeFlow on an ADL-reduced position", () => {
  it("never asks Core to close more than the effective size", async () => {
    let acct: EngineAccount | null = { address: Keypair.generate().publicKey, owner: OWNER, capital: 1_000n, lockedMargin: 0n, equity: 1_000n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: [{ marketId: "M", symbol: "M", side: "long", size: eff, rawSize: raw, closeSize: eff - 1n, notional: eff * 100n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] };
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
    expect(closeSizes[0]).toBe(eff - 1n);     // the adapter's close cap (floor), not the ceil `size`, goes to the program
  });
  it("an engine that reports no close cap for a leg whose effective size differs from its raw basis is not closed on a guess", async () => {
    const acct: EngineAccount = { address: Keypair.generate().publicKey, owner: OWNER, capital: 1_000n, lockedMargin: 0n, equity: 1_000n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: [{ marketId: "M", symbol: "M", side: "long", size: eff, rawSize: raw, notional: eff * 100n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] };
    let planned = 0;
    const f = { kind: "lean", capabilities: {}, findAccount: async () => acct, getAccount: async () => acct, planClose: async () => { planned++; return { label: "c", instructions: [ix("c")], signers: [] }; }, planRealizeFlat: async () => null, isTransientError: () => false };
    await expect(closeFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: (async () => "sig") as never, sleep: async () => {} }, { marketId: "M" })).rejects.toThrow(/close cap/);
    expect(planned).toBe(0);
  });
  it("R2-2: no close cap is no close, even when size === rawSize (the ceil can be 1 above the floor cap: adl 0.9999 on raw 5000)", async () => {
    const acct: EngineAccount = { address: Keypair.generate().publicKey, owner: OWNER, capital: 1_000n, lockedMargin: 0n, equity: 1_000n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: [{ marketId: "M", symbol: "M", side: "long", size: 5000n, rawSize: 5000n, notional: 500_000n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] };
    let planned = 0;
    const f = { kind: "lean", capabilities: {}, findAccount: async () => acct, getAccount: async () => acct, planClose: async () => { planned++; return { label: "c", instructions: [ix("c")], signers: [] }; }, planRealizeFlat: async () => null, isTransientError: () => false };
    await expect(closeFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: (async () => "sig") as never, sleep: async () => {} }, { marketId: "M" })).rejects.toThrow(/close cap/);
    expect(planned).toBe(0);
  });
});
