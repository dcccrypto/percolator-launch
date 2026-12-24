/**
 * #4032 council r2 (R1-4 partial): the prefetch gate in OrderTicket (size > 0, connected non-mock wallet, one per 10 s).
 * Harness copied from OrderTicket.pending-row-behaviour.test.tsx. Original header:
 * Audit #10 / GH#2804 follow-up: a trade whose confirmation timed out may still land. The ticket
 * keeps submit disabled while it watches the signature, then resolves the line (landed / dropped /
 * undetermined). It never flashes back to idle with the same order filled in.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  prewarm: vi.fn(),
  useWalletCompat: vi.fn(),
  useConnectionCompat: vi.fn(),
  useUserAccount: vi.fn(),
  useSlabState: vi.fn(),
  useEngineState: vi.fn(),
  trade: vi.fn(),
  check: vi.fn(),
  fundAndTrade: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: mocks.useWalletCompat, useConnectionCompat: mocks.useConnectionCompat }));
vi.mock("@/hooks/useUserAccount", () => ({ useUserAccount: mocks.useUserAccount, useUserAccountScanPending: () => false }));
vi.mock("@/components/providers/SlabProvider", () => ({ useSlabState: mocks.useSlabState }));
vi.mock("@/hooks/useEngineState", () => ({ useEngineState: mocks.useEngineState }));
vi.mock("@solana/spl-token", () => ({ getAssociatedTokenAddressSync: vi.fn(() => new PublicKey("11111111111111111111111111111111")) }));
vi.mock("@/hooks/useFirstTrade", () => ({ useFirstTrade: () => ({ fundAndTrade: mocks.fundAndTrade, loading: false }) }));
vi.mock("@/hooks/useTrade", () => ({ useTrade: () => ({ trade: mocks.trade, loading: false, error: null }), prewarmTradeSubmission: vi.fn() }));
vi.mock("@/hooks/useMarketFillCap", () => ({ useMarketFillCap: () => null }));
vi.mock("@/hooks/useTokenMeta", () => ({ useTokenMeta: () => null }));
vi.mock("@/hooks/useOracleFreshness", () => ({ useOracleFreshness: () => ({ isStale: false, stale: false }) }));
vi.mock("@/hooks/useEngineFreshness", () => ({ useEngineFreshness: () => ({ engineStale: false }) }));
vi.mock("@/hooks/usePrivySafe", () => ({ usePrivyLogin: () => vi.fn(), usePrivyAvailable: () => false }));
vi.mock("@/hooks/useWalletAdapterAvailable", () => ({ useWalletAdapterAvailable: () => true }));
vi.mock("@/hooks/useLivePrice", () => ({ useLivePrice: () => ({ priceE6: 1_000_000n, priceUsd: 1 }) }));
vi.mock("@/lib/mock-mode", () => ({ isMockMode: () => false }));
vi.mock("@/lib/priceStore/priceStore", async (orig) => ({
  ...(await orig<object>()),
  getLivePriceSnapshot: () => ({ priceUsd: 1, priceE6: 1_000_000n }),
}));
vi.mock("@/lib/mock-trade-data", () => ({ isMockSlab: () => false, getMockUserAccountIdle: () => null, getMockUserAccount: () => null }));
// Only the network read is stubbed; timedOutSignature is the real code.
vi.mock("@/lib/tx", async (orig) => ({
  ...(await orig<typeof import("@/lib/tx")>()),
  prewarmTxLanding: mocks.prewarm,
  checkSignatureLanded: mocks.check,
}));
vi.mock("@/components/trade/DepositWithdrawCard", () => ({ DepositWithdrawCard: () => null }));
vi.mock("@/components/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/trade/TradeConfirmationModal", () => ({
  TradeConfirmationModal: (p: { onConfirm: () => void }) => (
    <button data-testid="confirm-trade" onClick={p.onConfirm}>confirm</button>
  ),
}));


import { OrderTicket } from "@/components/trade/OrderTicket";

const SLAB = "CjdnH8fTmxNMsuUevBt9VjSi87E3ESTcuWuoSrjUjvXE";
const MINT = new PublicKey("So11111111111111111111111111111111111111112");
const CONN = { tag: "conn" };
const size = (v: string) => act(async () => { fireEvent.change(screen.getByTestId("trade-size-input"), { target: { value: v } }); });
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.useWalletCompat.mockReturnValue({ publicKey: new PublicKey("11111111111111111111111111111111"), connected: true, wallet: { adapter: { name: "Phantom" } } });
  mocks.useConnectionCompat.mockReturnValue({ connection: CONN });
  mocks.useUserAccount.mockReturnValue({ account: { capital: 1_000_000_000n, positionSize: 0n, entryPrice: 0n, pnl: 0n }, accountIndex: 0 });
  mocks.useSlabState.mockReturnValue({ accounts: [], config: { collateralMint: MINT, decimals: 6 }, header: null, refresh: mocks.refresh, programId: new PublicKey("11111111111111111111111111111111") });
  mocks.useEngineState.mockReturnValue({ engine: null, params: { initialMarginBps: 1000n, maintenanceMarginBps: 500n }, insuranceBalance: 1_000_000n, totalOI: 0n, hasData: true });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("OrderTicket prefetch gate (behaviour)", () => {
  it("no size typed -> no prefetch; a size -> exactly one prefetch on the ticket's connection", async () => {
    render(<OrderTicket slabAddress={SLAB} />);
    await advance(50);
    expect(mocks.prewarm).not.toHaveBeenCalled();
    await size("5");
    expect(mocks.prewarm).toHaveBeenCalledTimes(1);
    expect(mocks.prewarm).toHaveBeenCalledWith(CONN);
  });

  it("10 s throttle: changing the size inside 10 s does not prefetch again; after 10 s it does", async () => {
    render(<OrderTicket slabAddress={SLAB} />);
    await size("5");
    expect(mocks.prewarm).toHaveBeenCalledTimes(1);
    await advance(3_000);
    await size("6");
    await advance(3_000);
    await size("7");
    expect(mocks.prewarm).toHaveBeenCalledTimes(1);
    await advance(4_500); // 10.5 s since the first prefetch
    await size("8");
    expect(mocks.prewarm).toHaveBeenCalledTimes(2);
  });

  it("connected but no signing wallet object -> no prefetch", async () => {
    mocks.useWalletCompat.mockReturnValue({ publicKey: new PublicKey("11111111111111111111111111111111"), connected: true, wallet: null });
    render(<OrderTicket slabAddress={SLAB} />);
    await size("5");
    await advance(50);
    expect(mocks.prewarm).not.toHaveBeenCalled();
  });

  it("wallet disconnects after a size was typed (>10 s later) -> no further prefetch", async () => {
    const w = { publicKey: new PublicKey("11111111111111111111111111111111"), wallet: { adapter: { name: "Phantom" } } };
    mocks.useWalletCompat.mockReturnValue({ ...w, connected: true });
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await size("5");
    expect(mocks.prewarm).toHaveBeenCalledTimes(1);
    await advance(11_000);
    mocks.useWalletCompat.mockReturnValue({ ...w, connected: false });
    r.rerender(<OrderTicket slabAddress={SLAB} />);
    await advance(50);
    expect(mocks.prewarm).toHaveBeenCalledTimes(1);
  });

  it("disconnected (a signing wallet object still present) with a size typed -> no prefetch", async () => {
    mocks.useWalletCompat.mockReturnValue({ publicKey: null, connected: false, wallet: { adapter: { name: "Phantom" } } });
    render(<OrderTicket slabAddress={SLAB} />);
    await size("5");
    await advance(50);
    expect(screen.getByTestId("trade-size-input")).toHaveValue("5");
    expect(mocks.prewarm).not.toHaveBeenCalled();
  });
});
