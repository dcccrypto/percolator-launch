/**
 * GH#2959: the first trade on a market is ONE transaction [create, init, deposit, trade].
 * It used to be two (A = create+init, B = deposit+trade) signed together with
 * signAllTransactions; a wallet that simulates each transaction on its own (Solflare) saw B fail
 * {"InstructionError":[3,"IncorrectProgramId"]} (the portfolio does not exist until A lands),
 * showed "Simulation failed" and disabled Approve.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { Keypair, PublicKey, TransactionInstruction, type Signer } from "@solana/web3.js";

const WRAPPER = new PublicKey("ETDLAdiAyWnEUngspYczTXUceT6X8f92eZQvr8nmSkWB");
const owner = Keypair.generate().publicKey;
const signAll = vi.fn();
const signOne = vi.fn();
const sendTx = vi.fn();
const findV17Portfolio = vi.fn();

vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: owner, signAllTransactions: signAll, signTransaction: signOne }),
  useConnectionCompat: () => ({
    connection: {
      getAccountInfo: vi.fn(async () => ({ data: Buffer.alloc(8192) })),
      getMinimumBalanceForRentExemption: vi.fn(async () => 1_000_000),
    },
  }),
}));
vi.mock("@/components/providers/SlabProvider", () => ({
  useSlabState: () => ({
    config: { collateralMint: Keypair.generate().publicKey },
    programId: WRAPPER,
    wrapperConfigV17: { tradeFeeBps: 5n },
    refresh: vi.fn(),
  }),
}));
vi.mock("@percolatorct/sdk", async (orig) => ({
  ...(await orig<typeof import("@percolatorct/sdk")>()),
  getAta: vi.fn(async () => Keypair.generate().publicKey),
  deriveVaultAuthority: vi.fn(() => [Keypair.generate().publicKey, 255]),
}));
vi.mock("@/lib/programAllowlist", () => ({ assertKnownProgram: vi.fn() }));
vi.mock("@/lib/deposit-guard", () => ({ assertDepositWithinBalance: vi.fn() }));
vi.mock("@/lib/v18-wire", () => ({
  fetchAssetMarketId: vi.fn(async () => 1n),
  fetchPortfolioIdentity: vi.fn(async () => ({ portfolioId: 7n, matcherSequence: 3n, positionEpoch: 1n })),
}));
vi.mock("@/hooks/useTrade", () => ({
  findV17Portfolio: (...a: unknown[]) => findV17Portfolio(...a),
  resolveLpTradeAccounts: vi.fn(async () => ({
    accountB: Keypair.generate().publicKey,
    matcherProg: Keypair.generate().publicKey,
    matcherCtx: Keypair.generate().publicKey,
    matcherDelegate: Keypair.generate().publicKey,
  })),
}));
vi.mock("@/lib/portfolio-invalidation", () => ({ invalidatePortfolio: vi.fn() }));
const nextIds: bigint[] = [];
vi.mock("@/lib/first-trade", async (orig) => {
  const real = await orig<typeof import("@/lib/first-trade")>();
  const ix = (tag: number, k: PublicKey) => new TransactionInstruction({ programId: WRAPPER, keys: [{ pubkey: k, isSigner: false, isWritable: true }], data: Buffer.from([tag]) });
  return {
    ...real,
    readNextPortfolioId: () => nextIds.shift() ?? 2n,
    buildFirstTradeInitIxs: (p: { portfolio: PublicKey }) => [ix(1, p.portfolio), ix(2, p.portfolio)],
    buildFundAndTradeIxs: (p: { portfolio: PublicKey }, id: { portfolioId: bigint }) => [ix(3, p.portfolio), ix(10 + Number(id.portfolioId), p.portfolio)],
  };
});
vi.mock("@/lib/tx", async (orig) => {
  const real = await orig<typeof import("@/lib/tx")>();
  return {
    ...real,
    sendTx: (...a: unknown[]) => sendTx(...a),
    signAllCompat: (...a: unknown[]) => signAll(...a),
  };
});

import { useFirstTrade, FIRST_TRADE_CU_CAP, PRESIGN_WAIT_ATTEMPTS, isPresignWaitable } from "@/hooks/useFirstTrade";
import { SimulationRefusal } from "@/lib/tx";
import { resolveUserMessage } from "@/lib/limits/user-message";

type SendArgs = { instructions: TransactionInstruction[]; signers?: Signer[]; computeUnitsFromSim?: { cap: number } };
const call = (i: number) => sendTx.mock.calls[i][0] as SendArgs;
const refusal = (code: number) =>
  new SimulationRefusal({ InstructionError: [5, { Custom: code }] }, [`Program ${WRAPPER.toBase58()} failed: custom program error: 0x${code.toString(16)}`], [
    ...Array.from({ length: 5 }, () => new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.alloc(0) })),
    new TransactionInstruction({ programId: WRAPPER, keys: [], data: Buffer.alloc(0) }),
  ]);

async function run(onRace?: () => void) {
  const { result } = renderHook(() => useFirstTrade(Keypair.generate().publicKey.toBase58()));
  let err: unknown = null;
  let out: Awaited<ReturnType<typeof result.current.fundAndTrade>> | null = null;
  await act(async () => {
    try {
      out = await result.current.fundAndTrade({ size: 1_000n, depositAtoms: 5_520_000n, limitPriceE6: 3_700n, amountLabel: "5.52 USDC", onRace });
    } catch (e) {
      err = e;
    }
  });
  return { err, out: out as Awaited<ReturnType<typeof result.current.fundAndTrade>> | null };
}


describe("useFirstTrade: the re-sign hook fires only after an earlier tx was broadcast (fresh council round)", () => {
  beforeEach(() => {
    sendTx.mockReset();
    findV17Portfolio.mockReset();
    findV17Portfolio.mockResolvedValue(null);
    nextIds.length = 0;
  });

  async function runCbs(cbs: { onResign?: () => void; onConfirming?: () => void }) {
    const { result } = renderHook(() => useFirstTrade(Keypair.generate().publicKey.toBase58()));
    let err: unknown = null;
    await act(async () => {
      try {
        await result.current.fundAndTrade({ size: 1_000n, depositAtoms: 5_520_000n, limitPriceE6: 3_700n, amountLabel: "5.52 USDC", ...cbs });
      } catch (e) {
        err = e;
      }
    });
    return err;
  }

  it("pre-sign 21 re-check (nothing broadcast) -> the re-check does NOT fire onResign", async () => {
    sendTx.mockRejectedValueOnce(refusal(21)).mockResolvedValueOnce("sigAfterWait");
    const onResign = vi.fn();
    const err = await runCbs({ onResign });
    expect(err).toBeNull();
    expect(sendTx).toHaveBeenCalledTimes(2);
    expect(onResign).not.toHaveBeenCalled();
  }, 10_000);

  it("an earlier tx WAS broadcast (onProgress ran) -> the next send fires onResign before it", async () => {
    const events: string[] = [];
    let n = 0;
    sendTx.mockImplementation(async (o: { onProgress?: (ms: number) => void }) => {
      n++;
      events.push(`send#${n}`);
      o.onProgress?.(0);
      if (n === 1) throw refusal(21);
      return "sig2";
    });
    const onResign = vi.fn(() => events.push("onResign"));
    await runCbs({ onResign });
    expect(sendTx).toHaveBeenCalledTimes(2);
    expect(events).toEqual(["send#1", "onResign", "send#2"]);
  }, 10_000);
});
