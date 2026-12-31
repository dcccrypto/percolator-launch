import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, PublicKey } from '@solana/web3.js';
import { blankPortfolio, marketImageOfLen } from '../helpers/v22-fixtures';

const mocks = vi.hoisted(() => ({
  sendTx: vi.fn(),
  getAccountInfo: vi.fn(),
  getProgramAccounts: vi.fn(),
  getMinimumBalanceForRentExemption: vi.fn(),
  getAccount: vi.fn(),
  updateInFlightStep: vi.fn(),
  deriveVaultAuthority: vi.fn(),
  deriveMatcherDelegate: vi.fn(),

  connection: null as unknown as Record<string, unknown>,
  wallet: null as unknown as Record<string, unknown>,
  config: null as unknown as Record<string, unknown>,
  getAssociatedTokenAddress: vi.fn(),
}));

// these rows pin what is sent, byte for byte, with the rent the fake node states; which answers are taken is rent.test.ts
vi.mock("@/lib/rent-read", async (o) => ({ ...(await o<object>()), rentFor: (c: { getMinimumBalanceForRentExemption(n: number): Promise<number> }, n: number) => c.getMinimumBalanceForRentExemption(n) }));
vi.mock('@/hooks/useWalletCompat', () => ({
  useConnectionCompat: () => ({
    connection: mocks.connection,
  }),
  useWalletCompat: () => mocks.wallet,
}));

vi.mock('@/lib/tx', () => ({
  sendTx: mocks.sendTx,
}));

vi.mock('@/lib/config', () => ({
  getConfig: () => mocks.config,
  // Mainnet forces the insufficient-balance path to stop execution
  // immediately after Step 2, without calling the pre-fund endpoint.
  getNetwork: () => 'mainnet',
}));

vi.mock('@/lib/inFlightMarket', () => ({
  saveInFlightMarket: vi.fn(),
  updateInFlightStep: mocks.updateInFlightStep,
  clearInFlightMarket: vi.fn(),
  loadLastInFlightMarket: vi.fn(() => null),
}));

vi.mock('@solana/spl-token', async () => {
  const actual = await vi.importActual<typeof import('@solana/spl-token')>('@solana/spl-token');

  return {
    ...actual,
    getAccount: mocks.getAccount,
    getAssociatedTokenAddress: mocks.getAssociatedTokenAddress,
  };
});

vi.mock('@percolatorct/sdk', async () => {
  const actual = await vi.importActual<typeof import('@percolatorct/sdk')>('@percolatorct/sdk');

  return {
    ...actual,
    deriveVaultAuthority: mocks.deriveVaultAuthority,
    deriveMatcherDelegate: mocks.deriveMatcherDelegate,
  };
});

import { useCreateMarket } from '@/hooks/useCreateMarket';

describe('useCreateMarket v17 matcher recovery', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    mocks.getMinimumBalanceForRentExemption.mockReset();
    mocks.getMinimumBalanceForRentExemption.mockResolvedValue(1_000_000);
    mocks.deriveMatcherDelegate.mockReset();

    mocks.getAssociatedTokenAddress.mockReset();
    mocks.getAssociatedTokenAddress.mockResolvedValue(new PublicKey(new Uint8Array(32).fill(24)));

    const walletKeypair = Keypair.generate();
    const programId = new PublicKey('69VUZ7a2BeXBTpRRManLamF5UWTaNR9B1hy5Se3cdXy9');
    const matcherProgramId = new PublicKey('4seJWjv3R5qfXY8R5ntuPHWsoqcVvaxvfFSnU2AnGMhT');

    mocks.connection = {
      getAccountInfo: mocks.getAccountInfo,
      getProgramAccounts: mocks.getProgramAccounts,
      getMinimumBalanceForRentExemption: mocks.getMinimumBalanceForRentExemption,
    };

    mocks.wallet = {
      publicKey: walletKeypair.publicKey,
      connected: true,
      connecting: false,
      signTransaction: vi.fn(async (tx) => tx),
      signAllTransactions: vi.fn(async (txs) => txs),
      signMessage: vi.fn(),
      disconnect: vi.fn(),
    };

    mocks.config = {
      programId: programId.toBase58(),
      matcherProgramId: matcherProgramId.toBase58(),
      programsBySlabTier: undefined,
    };

    mocks.sendTx.mockResolvedValue('mock-signature');

    mocks.deriveVaultAuthority.mockReturnValue([new PublicKey(new Uint8Array(32).fill(23)), 255]);

    // Stop execution at the beginning of Step 3. This isolates Step 2:
    // no deposit, insurance, or crank transaction can be submitted.
    mocks.getAccount.mockResolvedValue({
      amount: 0n,
    });
  });

  const createParams = (mint: PublicKey) => ({
    mint,
    initialPriceE6: 100_000_000n,
    lpCollateral: 1_000_000n,
    insuranceAmount: 100_000n,
    oracleFeed: '0'.repeat(64),
    invert: false,
    tradingFeeBps: 10,
    initialMarginBps: 1_500,
    maxAccounts: 4_096,
    decimals: 6,
    symbol: 'TEST',
    name: 'Test Market',
    oracleMode: 'admin' as const,
  });

  const makeAccount = (data: Buffer, owner: PublicKey) => ({
    data,
    executable: false,
    lamports: 1,
    owner,
    rentEpoch: 0,
  });

  it('resumes TX B-D when the existing LP matcher config is empty', async () => {
    const actualSdk =
      await vi.importActual<typeof import('@percolatorct/sdk')>('@percolatorct/sdk');

    const walletPublicKey = (mocks.wallet as { publicKey: PublicKey }).publicKey;

    const programId = new PublicKey((mocks.config as { programId: string }).programId);

    const matcherProgramId = new PublicKey(
      (mocks.config as { matcherProgramId: string }).matcherProgramId,
    );

    const slabKeypair = Keypair.fromSeed(new Uint8Array(32).fill(41));

    const lpPortfolioKeypair = Keypair.generate();
    const mint = Keypair.generate().publicKey;

    const v17Magic = Buffer.from([0x00, 0x36, 0x31, 0x56, 0x43, 0x52, 0x45, 0x50]);

    const slabData = marketImageOfLen(26_364); // wrapper header of the ACTIVE mode (VERSION 18 / 19)

    const slabAccount = makeAccount(slabData, programId);

    // The ACTIVE layout's portfolio (9,563 B v18 / 10,603 B v19, with the engine provenance header on v2.2); header + kind byte below.
    const emptyPortfolioData = blankPortfolio();
    // Standalone account kind byte (V17_KIND_PORTFOLIO = 2 at offset 10). Since
    // 0d975d00 TX C (SetMatcherConfig) live-reads the portfolio identity through
    // parsePortfolioV17, which asserts this header — a real InitUser portfolio has it.
    emptyPortfolioData[10] = 2;

    slabKeypair.publicKey.toBuffer().copy(emptyPortfolioData, 16);

    walletPublicKey.toBuffer().copy(emptyPortfolioData, 80);

    mocks.getProgramAccounts.mockResolvedValue([
      {
        pubkey: lpPortfolioKeypair.publicKey,
        account: makeAccount(emptyPortfolioData, programId),
      },
    ]);

    const expectedDelegate = new PublicKey(new Uint8Array(32).fill(42));

    let recoveredContextPk: PublicKey | null = null;

    mocks.deriveMatcherDelegate.mockImplementation((...args: unknown[]) => {
      recoveredContextPk = args[5] as PublicKey;
      return [expectedDelegate, 255];
    });

    const actualWeb3ForSystemProgram =
      await vi.importActual<typeof import('@solana/web3.js')>('@solana/web3.js');

    const createMatcherAccountSpy = vi
      .spyOn(actualWeb3ForSystemProgram.SystemProgram, 'createAccount')
      .mockImplementation(
        () =>
          new actualWeb3ForSystemProgram.TransactionInstruction({
            keys: [],
            programId: actualWeb3ForSystemProgram.SystemProgram.programId,
            data: Buffer.alloc(0),
          }),
      );

    mocks.sendTx
      .mockResolvedValueOnce('matcher-context-created')
      .mockResolvedValueOnce('matcher-config-stored')
      .mockResolvedValueOnce('matcher-context-initialized');

    mocks.getAccountInfo.mockImplementation(async (pubkey: PublicKey) => {
      if (pubkey.equals(slabKeypair.publicKey)) {
        return slabAccount;
      }

      if (pubkey.equals(lpPortfolioKeypair.publicKey)) {
        if (!recoveredContextPk) {
          throw new Error('Recovered context was not derived before verification');
        }

        const recoveredPortfolioData = Buffer.from(emptyPortfolioData);

        // v18 (24d5d19d): the 104-byte matcher config is followed by the
        // identity trailer, so it is no longer the final 104 bytes.
        const configOffset =
          recoveredPortfolioData.length - 104 - actualSdk.V17_PORTFOLIO_IDENTITY_TRAILER_LEN;

        matcherProgramId.toBuffer().copy(recoveredPortfolioData, configOffset);

        recoveredContextPk.toBuffer().copy(recoveredPortfolioData, configOffset + 32);

        expectedDelegate.toBuffer().copy(recoveredPortfolioData, configOffset + 64);

        recoveredPortfolioData.writeBigUInt64LE(1n, configOffset + 96);

        return makeAccount(recoveredPortfolioData, programId);
      }

      if (recoveredContextPk && pubkey.equals(recoveredContextPk)) {
        const matcherContextData = Buffer.alloc(actualSdk.MATCHER_CONTEXT_LEN);

        expectedDelegate.toBuffer().copy(matcherContextData, actualSdk.CTX_VAMM_OFFSET + 16);

        return makeAccount(matcherContextData, matcherProgramId);
      }

      return null;
    });

    // create(params, 2) continues into Step 3 after successful recovery.
    // Stop deliberately before any Step 3 transaction is submitted.
    const { result } = renderHook(() => useCreateMarket());

    act(() => {
      result.current.restoreSlabKeypair(slabKeypair, slabKeypair.publicKey.toBase58());
    });

    await act(async () => {
      await result.current.create(createParams(mint), 2);
    });

    expect(createMatcherAccountSpy).toHaveBeenCalledTimes(1);

    const createMatcherAccountParams = createMatcherAccountSpy.mock.calls[0]?.[0];

    expect(createMatcherAccountParams).toBeDefined();

    expect(createMatcherAccountParams?.fromPubkey.equals(walletPublicKey)).toBe(true);

    expect(
      createMatcherAccountParams?.newAccountPubkey.equals(recoveredContextPk as PublicKey),
    ).toBe(true);

    expect(createMatcherAccountParams?.programId.equals(matcherProgramId)).toBe(true);

    expect(createMatcherAccountParams?.lamports).toBe(1_000_000);

    expect(createMatcherAccountParams?.space).toBe(actualSdk.MATCHER_CONTEXT_LEN);

    // Step 2 recovery completed successfully. The zero-balance fixture
    // stops the flow before any Step 3 deposit transaction is submitted.
    expect(result.current.state.error).toContain('Insufficient token balance for deposit');

    // D2: create ctx + SetMatcherConfig + InitMatcherCtx are ONE transaction, the ctx keypair co-signing.
    expect(mocks.sendTx).toHaveBeenCalledTimes(1);

    const calls = mocks.sendTx.mock.calls.map(
      ([request]) =>
        request as {
          instructions: Array<{
            data: Uint8Array;
            programId: PublicKey;
          }>;
          signers?: Keypair[];
        },
    );

    // TX A must not be repeated. The recovery transaction is TX B (create + 68 + 83).
    expect(calls[0]?.instructions).toHaveLength(3);
    expect(calls[0]?.signers).toHaveLength(1);

    expect(calls[0]?.signers?.[0]?.publicKey.equals(recoveredContextPk as PublicKey)).toBe(true);

    // SetMatcherConfig and InitMatcherCtx retain their wrapper instruction tags, in order.
    expect(calls[0]?.instructions[1]?.data[0]).toBe(68);
    expect(calls[0]?.instructions[2]?.data[0]).toBe(83);

    expect(mocks.updateInFlightStep).toHaveBeenCalledWith(slabKeypair.publicKey.toBase58(), 3);
  });

  it('replaces an uninitialized committed ctx with a fresh keypair: create + 68 + 83 in one signed tx (D2)', async () => {
    const actualSdk =
      await vi.importActual<typeof import('@percolatorct/sdk')>('@percolatorct/sdk');

    const walletPublicKey = (mocks.wallet as { publicKey: PublicKey }).publicKey;

    const programId = new PublicKey((mocks.config as { programId: string }).programId);

    const matcherProgramId = new PublicKey(
      (mocks.config as { matcherProgramId: string }).matcherProgramId,
    );

    const slabKeypair = Keypair.fromSeed(new Uint8Array(32).fill(43));

    const lpPortfolioKeypair = Keypair.generate();
    const matcherContextKeypair = Keypair.generate();
    const mint = Keypair.generate().publicKey;

    const expectedDelegate = new PublicKey(new Uint8Array(32).fill(44));

    mocks.deriveMatcherDelegate.mockReturnValue([expectedDelegate, 255]);

    const v17Magic = Buffer.from([0x00, 0x36, 0x31, 0x56, 0x43, 0x52, 0x45, 0x50]);

    const slabData = marketImageOfLen(26_364); // wrapper header of the ACTIVE mode (VERSION 18 / 19)

    const slabAccount = makeAccount(slabData, programId);

    const portfolioData = blankPortfolio(); // the ACTIVE layout's portfolio (header, VERSION, provenance on v2.2)
    portfolioData[10] = 2; // V17_KIND_PORTFOLIO, as on a real InitUser portfolio

    slabKeypair.publicKey.toBuffer().copy(portfolioData, 16);

    walletPublicKey.toBuffer().copy(portfolioData, 80);

    // v18 (24d5d19d): matcher config sits before the identity trailer.
    const configOffset =
      portfolioData.length - 104 - actualSdk.V17_PORTFOLIO_IDENTITY_TRAILER_LEN;

    matcherProgramId.toBuffer().copy(portfolioData, configOffset);

    matcherContextKeypair.publicKey.toBuffer().copy(portfolioData, configOffset + 32);

    expectedDelegate.toBuffer().copy(portfolioData, configOffset + 64);

    portfolioData.writeBigUInt64LE(1n, configOffset + 96);
    // identity trailer of an ALREADY-ENABLED portfolio: portfolio_id 7, matcher_sequence 5 (> 0)
    portfolioData.writeBigUInt64LE(7n, configOffset + 104);
    portfolioData.writeBigUInt64LE(5n, configOffset + 112);

    mocks.getProgramAccounts.mockResolvedValue([
      {
        pubkey: lpPortfolioKeypair.publicKey,
        account: makeAccount(portfolioData, programId),
      },
    ]);

    let contextReads = 0;

    mocks.getAccountInfo.mockImplementation(async (pubkey: PublicKey) => {
      if (pubkey.equals(slabKeypair.publicKey)) {
        return slabAccount;
      }

      if (pubkey.equals(lpPortfolioKeypair.publicKey)) {
        return makeAccount(portfolioData, programId);
      }

      if (pubkey.equals(matcherContextKeypair.publicKey)) {
        contextReads += 1;

        const matcherContextData = Buffer.alloc(actualSdk.MATCHER_CONTEXT_LEN);

        // First read: TX D has not landed.
        // Second read: final post-recovery verification.
        if (contextReads >= 2) {
          expectedDelegate.toBuffer().copy(matcherContextData, actualSdk.CTX_VAMM_OFFSET + 16);
        }

        return makeAccount(matcherContextData, matcherProgramId);
      }

      return null;
    });

    // jsdom cannot build the real createAccount instruction (as in the test above); only its use matters here.
    const actualWeb3ForSystemProgram = await vi.importActual<typeof import('@solana/web3.js')>('@solana/web3.js');
    vi.spyOn(actualWeb3ForSystemProgram.SystemProgram, 'createAccount').mockImplementation(
      () => ({ keys: [], programId: actualWeb3ForSystemProgram.SystemProgram.programId, data: Buffer.alloc(0) }) as never,
    );

    mocks.sendTx.mockResolvedValue('matcher-context-initialized');

    const { result } = renderHook(() => useCreateMarket());

    act(() => {
      result.current.restoreSlabKeypair(slabKeypair, slabKeypair.publicKey.toBase58());
    });

    await act(async () => {
      await result.current.create(createParams(mint), 2);
    });

    expect(mocks.sendTx).toHaveBeenCalledTimes(1);

    const request = mocks.sendTx.mock.calls[0]?.[0] as {
      instructions: Array<{
        data: Uint8Array;
      }>;
      signers?: Keypair[];
    };

    // D2: no bare 83. A fresh ctx keypair (not the stale committed one) co-signs create + 68 + 83.
    expect(request.instructions).toHaveLength(3);
    expect(request.instructions[1]?.data[0]).toBe(68);
    expect(request.instructions[2]?.data[0]).toBe(83);
    expect(request.signers).toHaveLength(1);
    expect(request.signers?.[0]?.publicKey.equals(matcherContextKeypair.publicKey)).toBe(false);

    // The re-point's 68 carries the LIVE identity of the already-enabled portfolio (id 7, sequence 5), not 0.
    const enc = (id: bigint, seq: bigint) =>
      Buffer.from(
        actualSdk.encodeSetMatcherConfig({
          portfolioId: id, expectedSequence: seq, assetGenerationFrontier: 15n, enabled: 1, tradeFeeCapBps: 10_000,
          expirySlot: actualSdk.MAX_BACKING_BUCKET_EXPIRY_SLOT,
        }),
      );
    const a = enc(0n, 0n), b = enc(0n, 5n);
    const seqOff = [...a].findIndex((v, n) => v !== b[n]);
    const idOff = [...a].findIndex((v, n) => v !== enc(7n, 0n)[n]);
    const data = Buffer.from(request.instructions[1]!.data);
    expect(data.readBigUInt64LE(seqOff)).toBe(5n);
    expect(data.readBigUInt64LE(idOff)).toBe(7n);

    expect(contextReads).toBe(2);

    expect(mocks.updateInFlightStep).toHaveBeenCalledWith(slabKeypair.publicKey.toBase58(), 3);
  });

  it('is a no-op when the committed matcher context is already initialized (D2)', async () => {
    const actualSdk =
      await vi.importActual<typeof import('@percolatorct/sdk')>('@percolatorct/sdk');

    const walletPublicKey = (mocks.wallet as { publicKey: PublicKey }).publicKey;

    const programId = new PublicKey((mocks.config as { programId: string }).programId);

    const matcherProgramId = new PublicKey(
      (mocks.config as { matcherProgramId: string }).matcherProgramId,
    );

    const slabKeypair = Keypair.fromSeed(new Uint8Array(32).fill(43));

    const lpPortfolioKeypair = Keypair.generate();
    const matcherContextKeypair = Keypair.generate();
    const mint = Keypair.generate().publicKey;

    const expectedDelegate = new PublicKey(new Uint8Array(32).fill(44));

    mocks.deriveMatcherDelegate.mockReturnValue([expectedDelegate, 255]);

    const v17Magic = Buffer.from([0x00, 0x36, 0x31, 0x56, 0x43, 0x52, 0x45, 0x50]);

    const slabData = marketImageOfLen(26_364); // wrapper header of the ACTIVE mode (VERSION 18 / 19)

    const slabAccount = makeAccount(slabData, programId);

    const portfolioData = blankPortfolio(); // the ACTIVE layout's portfolio (header, VERSION, provenance on v2.2)
    portfolioData[10] = 2; // V17_KIND_PORTFOLIO, as on a real InitUser portfolio

    slabKeypair.publicKey.toBuffer().copy(portfolioData, 16);

    walletPublicKey.toBuffer().copy(portfolioData, 80);

    // v18 (24d5d19d): matcher config sits before the identity trailer.
    const configOffset =
      portfolioData.length - 104 - actualSdk.V17_PORTFOLIO_IDENTITY_TRAILER_LEN;

    matcherProgramId.toBuffer().copy(portfolioData, configOffset);

    matcherContextKeypair.publicKey.toBuffer().copy(portfolioData, configOffset + 32);

    expectedDelegate.toBuffer().copy(portfolioData, configOffset + 64);

    portfolioData.writeBigUInt64LE(1n, configOffset + 96);

    mocks.getProgramAccounts.mockResolvedValue([
      {
        pubkey: lpPortfolioKeypair.publicKey,
        account: makeAccount(portfolioData, programId),
      },
    ]);

    let contextReads = 0;

    mocks.getAccountInfo.mockImplementation(async (pubkey: PublicKey) => {
      if (pubkey.equals(slabKeypair.publicKey)) {
        return slabAccount;
      }

      if (pubkey.equals(lpPortfolioKeypair.publicKey)) {
        return makeAccount(portfolioData, programId);
      }

      if (pubkey.equals(matcherContextKeypair.publicKey)) {
        contextReads += 1;

        const matcherContextData = Buffer.alloc(actualSdk.MATCHER_CONTEXT_LEN);

        // First read: TX D has not landed.
        // Second read: final post-recovery verification.
        if (contextReads >= 1) {
          expectedDelegate.toBuffer().copy(matcherContextData, actualSdk.CTX_VAMM_OFFSET + 16);
        }

        return makeAccount(matcherContextData, matcherProgramId);
      }

      return null;
    });

    mocks.sendTx.mockResolvedValue('matcher-context-initialized');

    const { result } = renderHook(() => useCreateMarket());

    act(() => {
      result.current.restoreSlabKeypair(slabKeypair, slabKeypair.publicKey.toBase58());
    });

    await act(async () => {
      await result.current.create(createParams(mint), 2);
    });

    expect(mocks.sendTx).not.toHaveBeenCalled();

    expect(mocks.updateInFlightStep).toHaveBeenCalledWith(slabKeypair.publicKey.toBase58(), 3);
  });
});
