/**
 * Council job910-4034 F9: the ticket returns to idle early only when the shown position equals (position before the order + the order's
 * signed size); any other change (another device, an ADL, a partial fill) waits for the 1500 ms cap. Pins settleRef.target and the
 * `existingPositionSize === st.target` check in components/trade/OrderTicket.tsx. Harness copied from OrderTicket.settle-after-landing.test.tsx.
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

async function submitOnce(side: "long" | "short" = "long") {
  if (side === "short") fireEvent.click(screen.getByTestId("trade-side-short"));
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

describe("OrderTicket settles early only on its own fill (council F9)", () => {
  // Mutation killed: idle on ANY position change (the pre-F9 `!== from` check).
  it("(a) an unrelated position (0 -> 7 while the order is +5): not idle before 1500 ms, idle at 1500 ms", async () => {
    let r!: ReturnType<typeof render>;
    mocks.trade.mockImplementation(async () => {
      mocks.useUserAccount.mockReturnValue(account(7_000_000n)); // another device / ADL changed it meanwhile
      await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
      return SIG;
    });
    r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    expect(mocks.trade).toHaveBeenCalledTimes(1);
    await advance(100);
    expect(submitEnabled()).toBe(false);
    await advance(1_200); // 1300 ms
    expect(submitEnabled()).toBe(false);
    await advance(100); // 1400 ms
    expect(submitEnabled()).toBe(false);
    await advance(200); // 1600 ms
    expect(submitEnabled()).toBe(true);
  });
  it("(a2) the unrelated change arrives AFTER landing: still waits for the cap", async () => {
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    mocks.useUserAccount.mockReturnValue(account(7_000_000n));
    await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
    await advance(500);
    expect(submitEnabled()).toBe(false);
    await advance(1_100);
    expect(submitEnabled()).toBe(true);
  });
  // Mutation killed: a target that is not from + size (e.g. from, or size alone) would idle late.
  it("(b) the shown position reaches from + size (+5): idle right away", async () => {
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce();
    await advance(100);
    expect(submitEnabled()).toBe(false);
    mocks.useUserAccount.mockReturnValue(account(5_000_000n));
    await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
    await advance(50);
    expect(submitEnabled()).toBe(true);
  });
  it("(c) a short order (-5) reaching from + size: idle right away", async () => {
    mocks.trade.mockResolvedValue(SIG);
    const r = render(<OrderTicket slabAddress={SLAB} />);
    await submitOnce("short");
    expect(mocks.trade).toHaveBeenCalledTimes(1);
    await advance(100);
    expect(submitEnabled()).toBe(false);
    mocks.useUserAccount.mockReturnValue(account(-5_000_000n));
    await act(async () => { r.rerender(<OrderTicket slabAddress={SLAB} />); });
    await advance(50);
    expect(submitEnabled()).toBe(true);
  });
});
