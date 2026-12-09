/**
 * ux-1209 F7: after a close returns the funds, the ticket's card showed "Getting Started / Deposit collateral to start
 * trading" plus an empty Withdraw form for an account holding 0. An emptied flat account now says where the money is.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PublicKey } from '@solana/web3.js';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { DepositWithdrawCard } from '@/components/trade/DepositWithdrawCard';

const mocks = vi.hoisted(() => ({
  useWalletCompat: vi.fn(),
  useConnectionCompat: vi.fn(),
  getTokenAccountBalance: vi.fn(),
  getAssociatedTokenAddressSync: vi.fn(),
  useUserAccount: vi.fn(),
  useSlabState: vi.fn(),
  useTokenMeta: vi.fn(),
  initUser: vi.fn(),
  deposit: vi.fn(),
}));

vi.mock('@/hooks/useWalletCompat', () => ({
  useWalletCompat: mocks.useWalletCompat,
  useConnectionCompat: mocks.useConnectionCompat,
}));

vi.mock('@solana/spl-token', () => ({
  getAssociatedTokenAddressSync: mocks.getAssociatedTokenAddressSync,
}));

vi.mock('@/hooks/useUserAccount', () => ({
  useUserAccount: mocks.useUserAccount,
}));

vi.mock('@/hooks/useDeposit', () => ({
  useDeposit: () => ({
    deposit: mocks.deposit,
    loading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/useWithdraw', () => ({
  useWithdraw: () => ({
    withdraw: vi.fn(),
    loading: false,
    error: null,
  }),
}));

vi.mock('@/hooks/useInitUser', () => ({
  useInitUser: () => ({
    initUser: mocks.initUser,
    loading: false,
    error: null,
  }),
}));

vi.mock('@/components/providers/SlabProvider', () => ({
  useSlabState: mocks.useSlabState,
}));

vi.mock('@/hooks/useTokenMeta', () => ({
  useTokenMeta: mocks.useTokenMeta,
}));

vi.mock('@/hooks/useLivePrice', () => ({
  useLivePrice: () => ({
    priceE6: null,
  }),
}));

vi.mock('@/lib/mock-mode', () => ({
  isMockMode: () => false,
}));

vi.mock('@/lib/mock-trade-data', () => ({
  isMockSlab: () => false,
  getMockUserAccount: () => null,
}));

vi.mock('@/lib/tx', () => ({
  prewarmTxLanding: vi.fn(),
}));

const scan = vi.hoisted(() => ({ snapshot: null as null | { pubkey: { equals: (x: unknown) => boolean }; portfolio: unknown } }));
vi.mock('@/lib/userAccountScan', async (orig) => ({ ...(await orig<typeof import('@/lib/userAccountScan')>()), getPortfolioRawSnapshot: () => scan.snapshot, makePortfolioScanKey: () => 'k' }));
vi.mock('@/components/trade/CloseTradingAccountRow', () => ({ CloseTradingAccountRow: () => <div data-testid="close-account">Close and get SOL back</div> }));

vi.mock('@/components/trade/DevnetTokenFaucetButton', () => ({
  DevnetTokenFaucetButton: () => <button>faucet</button>,
}));

describe("DepositWithdrawCard: emptied flat account, withdraw view (F7)", () => {
  const walletA = new PublicKey('11111111111111111111111111111111');
  const walletB = new PublicKey('So11111111111111111111111111111111111111112');
  const collateralMint = new PublicKey('SysvarRent111111111111111111111111111111111');

  const connection = {
    getTokenAccountBalance: mocks.getTokenAccountBalance,
  };

  let activeWallet = walletA;

  beforeEach(() => {
    vi.clearAllMocks();

    activeWallet = walletA;

    mocks.useWalletCompat.mockImplementation(() => ({
      connected: true,
      publicKey: activeWallet,
    }));

    mocks.useConnectionCompat.mockReturnValue({
      connection,
    });

    mocks.getAssociatedTokenAddressSync.mockReturnValue(collateralMint);

    mocks.useUserAccount.mockReturnValue(null);

    mocks.useSlabState.mockReturnValue({
      config: {
        collateralMint,
      },
      params: null,
    });

    mocks.useTokenMeta.mockReturnValue({
      symbol: 'USDC',
      decimals: 6,
    });

    mocks.deposit.mockResolvedValue('deposit-signature');

    mocks.initUser.mockResolvedValue({
      sig: 'test-signature',
    });
  });

  const empty = { idx: 0, pubkey: walletA, account: { capital: 0n, positionSize: 0n, entryPrice: 0n, pnl: 0n } };

  it("says nothing is left and the funds are in the wallet; no Getting Started, no empty Withdraw form", async () => {
    mocks.getTokenAccountBalance.mockResolvedValue({ value: { amount: '99780000', decimals: 6 } });
    mocks.useUserAccount.mockReturnValue(empty);
    render(<DepositWithdrawCard slabAddress="test-slab" initialMode="withdraw" />);
    await waitFor(() => expect(screen.getByTestId('withdraw-nothing-left')).toBeInTheDocument());
    expect(screen.getByTestId('withdraw-nothing-left').textContent).toMatch(/holds 0 USDC/);
    // Council ux1209-4038 r1 #1: never says where the money went (it may have been lost, not returned).
    expect(screen.getByTestId('withdraw-nothing-left').textContent).not.toMatch(/wallet/i);
    expect(screen.queryByText(/Getting Started/i)).toBeNull();
    expect(screen.queryByTestId('withdraw-submit')).toBeNull();
    expect(screen.queryByTestId('withdraw-amount-input')).toBeNull();
  });

  it("a liquidated / fully lost account (pnl < 0) with an empty wallet is not told its USDC is in the wallet", async () => {
    mocks.getTokenAccountBalance.mockResolvedValue({ value: { amount: '0', decimals: 6 } });
    mocks.useUserAccount.mockReturnValue({ ...empty, account: { ...empty.account, pnl: -5_000_000n } });
    render(<DepositWithdrawCard slabAddress="test-slab" initialMode="withdraw" />);
    await waitFor(() => expect(screen.getByTestId('withdraw-nothing-left')).toBeInTheDocument());
    expect(screen.getByTestId('withdraw-nothing-left').textContent).not.toMatch(/wallet/i);
    // council r2 A: never points at a close-account row (it only renders for a closable account)
    expect(screen.getByTestId('withdraw-nothing-left').textContent).not.toMatch(/close the account|SOL rent/);
  });

  it("council r3 #4 (R2-A): with the close-account row on screen, the empty line still makes no rent/close claim of its own", async () => {
    mocks.getTokenAccountBalance.mockResolvedValue({ value: { amount: '0', decimals: 6 } });
    mocks.useUserAccount.mockReturnValue({ ...empty, account: { ...empty.account, pnl: -5_000_000n } });
    mocks.useSlabState.mockReturnValue({ config: { collateralMint }, params: null, programId: walletB });
    scan.snapshot = { pubkey: { equals: () => true }, portfolio: {} };
    try {
      render(<DepositWithdrawCard slabAddress="test-slab" initialMode="withdraw" />);
      await waitFor(() => expect(screen.getByTestId('withdraw-nothing-left')).toBeInTheDocument());
      expect(screen.getByTestId('withdraw-nothing-left').textContent).not.toMatch(/close the account|SOL rent/);
    } finally { scan.snapshot = null; }
  });

  it("CONTROL: a funded flat account keeps the Withdraw form", async () => {
    mocks.getTokenAccountBalance.mockResolvedValue({ value: { amount: '0', decimals: 6 } });
    mocks.useUserAccount.mockReturnValue({ ...empty, account: { ...empty.account, capital: 5_000_000n } });
    render(<DepositWithdrawCard slabAddress="test-slab" initialMode="withdraw" />);
    await waitFor(() => expect(screen.getByTestId('withdraw-submit')).toBeInTheDocument());
    expect(screen.queryByTestId('withdraw-nothing-left')).toBeNull();
  });

  it("CONTROL: a new account on the deposit tab keeps Getting Started", async () => {
    mocks.getTokenAccountBalance.mockResolvedValue({ value: { amount: '99780000', decimals: 6 } });
    mocks.useUserAccount.mockReturnValue(empty);
    render(<DepositWithdrawCard slabAddress="test-slab" />);
    await waitFor(() => expect(screen.getByText(/Getting Started/i)).toBeInTheDocument());
  });
});
