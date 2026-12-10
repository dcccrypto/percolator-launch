/**
 * Council job910-4034 F9 regression (ported from the trader seat's PoC, which asserted the BUG: idle on an unrelated position change).
 * The ticket may go idle early only when the shown position is the one this order fills to (position before + signed size); any other change
 * (another device, an ADL, a partial fill) waits for the 1500 ms cap. Fail-first: this file fails on 6d0fb5ee1 (settle on ANY change).
 * Original header:
 * J10: after a landed order the ticket returns to idle (submit enabled again) as soon as it shows the new position (settleRef effect), instead of
 * a fixed 1500 ms; 1500 ms stays the fallback when the position never changes (a WS miss, a zero fill); nothing is left running after unmount.
 * Harness copied from OrderTicket.pending-row-behaviour.test.tsx.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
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
  prewarmTxLanding: vi.fn(),
  checkSignatureLanded: mocks.check,
}));
vi.mock("@/components/trade/DepositWithdrawCard", () => ({ DepositWithdrawCard: () => null }));
vi.mock("@/components/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/trade/TradeConfirmationModal", () => ({
  TradeConfirmationModal: (p: { onConfirm: () => void }) => (
    <button data-testid="confirm-trade" onClick={p.onConfirm}>confirm</button>
  ),
}));


import { OrderTicket } from "@/components/trade/OrderTicket";
import { clearPendingFill } from "@/lib/pendingFills";


const SLAB = "CjdnH8fTmxNMsuUevBt9VjSi87E3ESTcuWuoSrjUjvXE";
const MINT = new PublicKey("So11111111111111111111111111111111111111112");
const SIG = bs58.encode(new Uint8Array(64).fill(9));
const CONN = { tag: "conn" };
const submitBtn = () => screen.getByTestId("trade-submit") as HTMLButtonElement;
/** The ticket clears the size after an order; typing a new one makes the submit button reflect ONLY the settle phase (disabled until idle). */
let typed = 0;
const submitEnabled = () => {
  fireEvent.change(screen.getByTestId("trade-size-input"), { target: { value: String(5 + (++typed % 2) / 10) } }); // always a changed value
  return !submitBtn().disabled;
};
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const account = (positionSize: bigint) => ({ account: { capital: 1_000_000_000n, positionSize, entryPrice: 0n, pnl: 0n }, accountIndex: 0 });

async function submitOnce() {
  fireEvent.change(screen.getByTestId("trade-size-input"), { target: { value: "5" } });
  await act(async () => { fireEvent.click(submitBtn()); });
  const confirm = screen.queryByTestId("confirm-trade");
  if (confirm) await act(async () => { fireEvent.click(confirm); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.useWalletCompat.mockReturnValue({ publicKey: new PublicKey("11111111111111111111111111111111"), connected: true });
  mocks.useConnectionCompat.mockReturnValue({ connection: CONN });
  mocks.useUserAccount.mockReturnValue(account(0n));
  mocks.useSlabState.mockReturnValue({ accounts: [], config: { collateralMint: MINT, decimals: 6 }, header: null, refresh: mocks.refresh, programId: new PublicKey("11111111111111111111111111111111") });
  mocks.useEngineState.mockReturnValue({ engine: null, params: { initialMarginBps: 1000n, maintenanceMarginBps: 500n }, insuranceBalance: 1_000_000n, totalOI: 0n, hasData: true });
});
afterEach(() => {
  cleanup();
  clearPendingFill(SLAB);
  vi.useRealTimers();
});

describe("F9: settle idles only on this order's own fill", () => {
  const SIZE = 5_000_000n; // the ticket's "5" at 6 decimals, long
  async function rerender(r: ReturnType<typeof render>, shown: bigint) {
    mocks.useUserAccount.mockReturnValue(account(shown));
    await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
  }
  it("an unrelated change while the order is in flight (3 -> 0, not 3 + 5): the ticket stays busy until the 1500 ms cap", async () => {
    let r!: ReturnType<typeof render>;
    mocks.useUserAccount.mockReturnValue(account(3_000_000n));
    mocks.trade.mockImplementation(async () => {
      mocks.useUserAccount.mockReturnValue(account(0n)); // another device closed it; this fill is not shown
      await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
      return SIG;
    });
    r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(20);
    expect(submitEnabled()).toBe(false);
    await advance(1600);
    expect(submitEnabled()).toBe(true); // the cap still releases it
  });
  it("an unrelated push AFTER trade() returned is also not this order's fill (3 -> 2 while waiting for 3 + 5)", async () => {
    mocks.useUserAccount.mockReturnValue(account(3_000_000n));
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(20);
    await rerender(r, 2_000_000n);
    await advance(20);
    expect(submitEnabled()).toBe(false);
    await advance(1600);
    expect(submitEnabled()).toBe(true);
  });
  it("a change in the wrong direction by the order's size (3 -> -2: a short of 5) is not a long 5 fill", async () => {
    mocks.useUserAccount.mockReturnValue(account(3_000_000n));
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await rerender(r, -2_000_000n);
    await advance(20);
    expect(submitEnabled()).toBe(false);
  });
  it("the order's own fill shown while in flight (0 -> 0 + 5): idle at once, before the cap", async () => {
    let r!: ReturnType<typeof render>;
    mocks.trade.mockImplementation(async () => {
      mocks.useUserAccount.mockReturnValue(account(SIZE));
      await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
      return SIG;
    });
    r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(20);
    expect(submitEnabled()).toBe(true);
  });
  it("the order's own fill arrives by a later push (3 + 5 = 8): idle on that push, before the cap", async () => {
    mocks.useUserAccount.mockReturnValue(account(3_000_000n));
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(20);
    expect(submitEnabled()).toBe(false);
    await rerender(r, 3_000_000n + SIZE);
    await advance(20);
    expect(submitEnabled()).toBe(true);
  });
  it("trade() throws (not landed): no settle timer, no idle from a later push", async () => {
    const r = render(<OrderTicket slabAddress={SLAB} />);
    mocks.trade.mockRejectedValue(new Error("User rejected the request."));
    await submitOnce();
    await advance(1300);
    const calls = mocks.refresh.mock.calls.length;
    await rerender(r, SIZE);
    await advance(3000);
    expect(mocks.refresh.mock.calls.length).toBe(calls);
  });
});
