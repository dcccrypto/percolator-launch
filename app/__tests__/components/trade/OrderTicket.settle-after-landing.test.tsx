/**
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

describe("OrderTicket settle after a landed order (J10)", () => {
  // Mutation killed: removing the `existingPositionSize !== st.from` branch of the position effect (the ticket would wait the full 1500 ms).
  it("the shown position changes: submit is enabled again right away, well before 1500 ms", async () => {
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    expect(mocks.trade).toHaveBeenCalledTimes(1);
    await advance(100);
    expect(submitEnabled()).toBe(false); // landed, still settling
    mocks.useUserAccount.mockReturnValue(account(5_000_000n)); // the account push / confirmed-fill patch
    await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
    await advance(50);
    expect(submitEnabled()).toBe(true);
  });
  // Mutation killed: dropping the 1500 ms fallback (or making it longer): the ticket would stay disabled when no position change arrives.
  it("the position never changes: still settling at 1400 ms, enabled again at 1500 ms (WS-miss fallback)", async () => {
    mocks.trade.mockResolvedValue(SIG);
    render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(1_300);
    expect(submitEnabled()).toBe(false);
    await advance(100); // 1400 ms
    expect(submitEnabled()).toBe(false);
    await advance(150); // 1550 ms
    expect(submitEnabled()).toBe(true);
  });
  it("the fallback also refreshes the slab once more (the 1500 ms refresh is kept)", async () => {
    mocks.trade.mockResolvedValue(SIG);
    render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    const atLanding = mocks.refresh.mock.calls.length;
    expect(atLanding).toBeGreaterThanOrEqual(1);
    await advance(1_600);
    expect(mocks.refresh.mock.calls.length).toBeGreaterThan(atLanding);
  });
  it("the position was already patched before trade() returned: idle at once, no 1500 ms wait", async () => {
    let r!: ReturnType<typeof render>;
    mocks.trade.mockImplementation(async () => {
      mocks.useUserAccount.mockReturnValue(account(5_000_000n));
      await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
      return SIG;
    });
    r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(50);
    expect(submitEnabled()).toBe(true);
  });
  it("a settle that ended on a position change does not fire the 1500 ms timer later (no second idle / refresh)", async () => {
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    mocks.useUserAccount.mockReturnValue(account(5_000_000n));
    await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
    await advance(50);
    expect(submitEnabled()).toBe(true);
    const calls = mocks.refresh.mock.calls.length;
    await advance(3_000);
    expect(mocks.refresh.mock.calls.length).toBe(calls); // the cleared settle timer did not refresh again
  });
  // Mutation killed: dropping the unmount cleanup of settleRef.
  it("unmount while settling: the settle timer is cleared (its refresh and idle never fire afterwards)", async () => {
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    const calls = mocks.refresh.mock.calls.length;
    r.unmount();
    await advance(5_000);
    expect(mocks.refresh.mock.calls.length).toBe(calls);
  });
});
