/**
 * #3736: bond deposit (108) and execute withdraw (110) are refused 84 VaultLpHarvestPending while the bound vault has
 * harvestable LP fees (wrapper bond_deposit_core / bond_withdraw_live_core). On a PRE-SIGN 84 the hook resends the
 * same instruction with 78 (LpVaultCrankFees) in front, in one transaction; without an 84 it never adds 78 (78 with
 * nothing to harvest refuses 38).
 */
import { act, renderHook } from "@testing-library/react";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { wrapperRefusal } from "@/lib/v22/refusal";
import type { EarnV22Context } from "@/lib/v22/earn-context";

const WRAPPER = resolveDevnetProgramIds().wrapper;
const m = vi.hoisted(() => ({ sendTx: vi.fn(), owner: null as unknown, crank: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: () => ({ connection: {} }), useWalletCompat: () => ({ publicKey: m.owner }) }));
vi.mock("@/hooks/useClusterSlot", () => ({ useClusterSlot: () => 10n }));
vi.mock("@/lib/tx", () => ({ sendTx: (...a: unknown[]) => m.sendTx(...a) }));
vi.mock("@/lib/v22/market-accounts", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  vaultTokenOf: () => Keypair.generate().publicKey,
  readBondAccounts: async () => ({ tranche: {}, position: { shares: 10n, pendingWithdrawShares: 10n }, trancheKey: Keypair.generate().publicKey, positionKey: Keypair.generate().publicKey }),
}));
vi.mock("@solana/spl-token", () => ({ getAssociatedTokenAddressSync: () => Keypair.generate().publicKey }));
const ix = (tag: number) => new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([tag]) });
vi.mock("@/lib/v22/sdk", async (orig) => {
  const real = await orig<Record<string, unknown>>();
  const { TransactionInstruction: T, Keypair: K } = await import("@solana/web3.js");
  const stub = (tag: number) => () => new T({ programId: K.generate().publicKey, keys: [], data: Buffer.from([tag]) });
  return { ...real, buildBondDepositIxV22: stub(108), buildBondRequestWithdrawIxV22: stub(109), buildBondExecuteWithdrawIxV22: stub(110) };
});
vi.mock("@/lib/v22/market-tails", () => ({
  fetchMarketTailsV22: async () => ({ bondTranche: Keypair.generate().publicKey, insuranceUnits: null, vaultLpExt: Keypair.generate().publicKey }),
}));
vi.mock("@/lib/pre-resolve", () => ({ buildLpCrankIx: (...a: unknown[]) => m.crank(...a) }));
vi.mock("@/lib/v22/bond-ui", async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  bondCardState: () => ({}),
  bondWithdrawQuote: () => ({ refusal: null, minOut: 1_000n }),
  bondDepositQuote: () => ({ refusal: null, minShares: 1n }),
}));

import { useBondV22 } from "@/hooks/useBondV22";
import { COMPUTE_PRESETS_V22 } from "@/lib/v22/sdk";

const k = () => Keypair.generate().publicKey;
const ctx: EarnV22Context = {
  market: k(), programId: new PublicKey(WRAPPER), collateralMint: k(), decimals: 6, symbol: "USDC", registryDomain: 0, lpPortfolio: k(),
  view: { vaultValue: 1_000_000n, seniorClaimEff: 0n } as unknown as EarnV22Context["view"], registryShares: null, oiLongQ: 0n, oiShortQ: 0n, lpEffAbsQ: 0n,
};

/** The shape sendTx's pre-sign simulation throws (lib/tx SimulationRefusal). */
function preSignRefusal(code: number, programId: string | null = WRAPPER) {
  return Object.assign(new Error(`Transaction simulation failed: custom program error: 0x${code.toString(16)}`), { name: "SimulationRefusal", code, programId, logs: [] });
}

async function mounted() {
  const r = renderHook(() => useBondV22(ctx));
  await act(async () => { await new Promise((res) => setTimeout(res, 10)); });
  return r;
}

const tags = (call: unknown[]) => ((call[0] as { instructions: TransactionInstruction[] }).instructions).map((i) => i.data[0]);
const units = (call: unknown[]) => (call[0] as { computeUnits: number }).computeUnits;

beforeEach(() => {
  __setDevnetV22ForTest(true);
  m.owner = Keypair.generate().publicKey;
  m.sendTx.mockReset();
  m.crank.mockReset();
  m.crank.mockImplementation(() => ix(78));
});
afterEach(() => __setDevnetV22ForTest(null));

describe("#3736 bond 108 / 110 bundle 78 on a pre-sign 84", () => {
  it("deposit: an 84 resends [78, 108] in one transaction and succeeds", async () => {
    m.sendTx.mockRejectedValueOnce(preSignRefusal(84)).mockResolvedValueOnce("sig");
    const { result } = await mounted();
    await act(async () => { await result.current.deposit(100n); });
    expect(m.sendTx).toHaveBeenCalledTimes(2);
    expect(tags(m.sendTx.mock.calls[0])).toEqual([108]);
    expect(tags(m.sendTx.mock.calls[1])).toEqual([78, 108]);
    expect(units(m.sendTx.mock.calls[1])).toBe(COMPUTE_PRESETS_V22.bondDeposit.units + COMPUTE_PRESETS_V22.lpVaultCrankFeesBond.units);
    // 78 for this bound vault on a bond market, cranked by the depositor into the registry's domain.
    const [, cranker, market, domain, bound, v22] = m.crank.mock.calls[0] as [PublicKey, PublicKey, PublicKey, number, boolean, { bond: boolean; lpPortfolio: PublicKey }];
    expect(cranker.equals(m.owner as PublicKey)).toBe(true);
    expect(market.equals(ctx.market)).toBe(true);
    expect(domain).toBe(ctx.registryDomain);
    expect(bound).toBe(true);
    expect(v22.bond).toBe(true);
    expect(v22.lpPortfolio.equals(ctx.lpPortfolio!)).toBe(true);
    expect(result.current.message).toBeNull();
  });

  it("execute withdraw: an 84 resends [78, 110] in one transaction", async () => {
    m.sendTx.mockRejectedValueOnce(preSignRefusal(84)).mockResolvedValueOnce("sig");
    const { result } = await mounted();
    await act(async () => { await result.current.executeWithdraw(); });
    expect(m.sendTx).toHaveBeenCalledTimes(2);
    expect(tags(m.sendTx.mock.calls[1])).toEqual([78, 110]);
    expect(result.current.message).toBeNull();
  });

  it("no 84: one send, no 78 (78 with nothing to harvest refuses 38)", async () => {
    m.sendTx.mockResolvedValue("sig");
    const { result } = await mounted();
    await act(async () => { await result.current.deposit(100n); });
    expect(m.sendTx).toHaveBeenCalledTimes(1);
    expect(tags(m.sendTx.mock.calls[0])).toEqual([108]);
    expect(m.crank).not.toHaveBeenCalled();
  });

  it("another refusal (or an 84 raised by a different program) is not retried", async () => {
    m.sendTx.mockRejectedValueOnce(preSignRefusal(21));
    const { result } = await mounted();
    await act(async () => { await result.current.deposit(100n); });
    expect(m.sendTx).toHaveBeenCalledTimes(1);
    m.sendTx.mockReset();
    m.sendTx.mockRejectedValueOnce(preSignRefusal(84, k().toBase58()));
    await act(async () => { await result.current.deposit(100n); });
    expect(m.sendTx).toHaveBeenCalledTimes(1);
  });

  it("a post-sign 84 (not a simulation refusal) is never resent", async () => {
    m.sendTx.mockRejectedValueOnce(wrapperRefusal(84));
    const { result } = await mounted();
    await act(async () => { await result.current.deposit(100n); });
    expect(m.sendTx).toHaveBeenCalledTimes(1);
    expect(result.current.message).not.toBeNull();
  });

  it("the withdraw request (109) is never bundled with 78", async () => {
    m.sendTx.mockRejectedValueOnce(preSignRefusal(84));
    const { result } = await mounted();
    await act(async () => { await result.current.requestWithdraw(5n); });
    expect(m.sendTx).toHaveBeenCalledTimes(1);
  });
});
