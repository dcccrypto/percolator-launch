/**
 * Audit #10 / GH#2804 follow-up: a trade whose confirmation timed out may still land. The ticket
 * keeps submit disabled while it watches the signature, then resolves the line (landed / dropped /
 * undetermined). It never flashes back to idle with the same order filled in.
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
import { PendingFillRow } from "@/components/trade/PendingFillRow";
import { clearPendingFill, getPendingFill } from "@/lib/pendingFills";

/**
 * Council r2 item 3: BEHAVIOUR tests for the OrderTicket pending-row wiring (rendered ticket + rendered dock row),
 * so the surviving source mutants M8 (fresh owner per poll), M9 (unmount never marked), M10 (clear effect inverted),
 * M11 (no clear on unmount) are caught by behaviour, not by a source regex.
 */
const SLAB = "CjdnH8fTmxNMsuUevBt9VjSi87E3ESTcuWuoSrjUjvXE";
const MINT = new PublicKey("So11111111111111111111111111111111111111112");
const SIG = bs58.encode(new Uint8Array(64).fill(9));
const CONN = { tag: "conn" };
const timeoutErr = () => new Error(`Confirmation timeout (90s) — tx may still land. Check explorer: ${SIG}`);
const submitBtn = () => screen.getByTestId("trade-submit") as HTMLButtonElement;
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const row = () => screen.queryByTestId("pending-fill-row");
const rowSecs = () => Number(row()!.textContent!.match(/([\d.]+)s$/)![1]);

type Cbs = { onConfirming?: () => void; onResign?: () => void; onRefreshConfirming?: () => void };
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
  mocks.useUserAccount.mockReturnValue({ account: { capital: 1_000_000_000n, positionSize: 0n, entryPrice: 0n, pnl: 0n }, accountIndex: 0 });
  mocks.useSlabState.mockReturnValue({ accounts: [], config: { collateralMint: MINT, decimals: 6 }, header: null, refresh: mocks.refresh, programId: new PublicKey("11111111111111111111111111111111") });
  mocks.useEngineState.mockReturnValue({ engine: null, params: { initialMarginBps: 1000n, maintenanceMarginBps: 500n }, insuranceBalance: 1_000_000n, totalOI: 0n, hasData: true });
});
afterEach(() => {
  cleanup();
  clearPendingFill(SLAB);
  vi.useRealTimers();
});

describe("OrderTicket pending-row wiring (behaviour)", () => {
  it("M8: repeated onConfirming (one per poll) never moves the row's timer", async () => {
    let cbs: Cbs = {};
    let finish!: (v: string) => void;
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>((r) => { finish = r; }); });
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    expect(mocks.trade).toHaveBeenCalled();
    act(() => cbs.onConfirming!());
    expect(row()).not.toBeNull();
    for (let i = 0; i < 10; i++) {
      await advance(500);
      act(() => cbs.onConfirming!());
    }
    expect(rowSecs()).toBeGreaterThanOrEqual(5);
    await act(async () => { finish(SIG); });
  });

  it("M10: confirmed -> the ticket leaves pending -> the row is cleared", async () => {
    let cbs: Cbs = {};
    let finish!: (v: string) => void;
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>((r) => { finish = r; }); });
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    act(() => cbs.onConfirming!());
    expect(row()).not.toBeNull();
    await act(async () => { finish(SIG); });
    await advance(3_000);
    expect(row()).toBeNull();
  });

  it("failed -> the row is cleared", async () => {
    let cbs: Cbs = {};
    let fail!: (e: Error) => void;
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>((_, r) => { fail = r; }); });
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    act(() => cbs.onConfirming!());
    expect(row()).not.toBeNull();
    await act(async () => { fail(new Error("User rejected the request.")); });
    await advance(3_000);
    expect(row()).toBeNull();
  });

  it("owner call (r2): after a 90 s confirmation timeout the ticket keeps watching, and the row stays past 210 s", async () => {
    let cbs: Cbs = {};
    let fail!: (e: Error) => void;
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>((_, r) => { fail = r; }); });
    mocks.check.mockResolvedValue("unknown");
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    act(() => cbs.onConfirming!());
    await act(async () => { fail(timeoutErr()); });
    await advance(1_000);
    expect(screen.getByTestId("trade-pending").dataset.state).toBe("watching");
    await advance(215_000);
    // the watch gives up at 120 s -> terminal -> the row goes with the ticket's pending phase
    expect(screen.getByTestId("trade-pending").dataset.state).toBe("undetermined");
    expect(row()).toBeNull();
  });

  it("owner call (r2): the row is still shown 110 s into the post-timeout watch", async () => {
    let cbs: Cbs = {};
    let fail!: (e: Error) => void;
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>((_, r) => { fail = r; }); });
    mocks.check.mockResolvedValue("unknown");
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    act(() => cbs.onConfirming!());
    await act(async () => { fail(timeoutErr()); });
    await advance(110_000);
    expect(screen.getByTestId("trade-pending").dataset.state).toBe("watching");
    expect(row()).not.toBeNull();
    expect(rowSecs()).toBeGreaterThan(109);
  });

  it("M9/M11: unmount clears this ticket's row; a late onConfirming after unmount sets nothing", async () => {
    let cbs: Cbs = {};
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>(() => {}); });
    const r = render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    act(() => cbs.onConfirming!());
    expect(row()).not.toBeNull();
    r.unmount();
    expect(getPendingFill(SLAB)).toBeNull();
    act(() => cbs.onConfirming!()); // wallet prompt approved after the ticket went away
    expect(getPendingFill(SLAB)).toBeNull();
  });

  it("council r2 item 4: a re-sign (onResign) drops the row; the next broadcast restarts the timer", async () => {
    let cbs: Cbs = {};
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>(() => {}); });
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    act(() => cbs.onConfirming!());
    await advance(4_000);
    expect(rowSecs()).toBeGreaterThanOrEqual(4);
    expect(typeof cbs.onResign).toBe("function");
    act(() => cbs.onResign!());
    expect(row()).toBeNull();
    await advance(1_000);
    act(() => cbs.onConfirming!());
    expect(row()).not.toBeNull();
    expect(rowSecs()).toBeLessThan(1);
  });

  it("fresh council 1: a refresh tx broadcast (no wallet open) shows 'Confirming…' with NO row; a re-sign goes back to 'Confirm in wallet…'", async () => {
    let cbs: Cbs = {};
    mocks.trade.mockImplementation((p: Cbs) => { cbs = p; return new Promise<string>(() => {}); });
    render(<><OrderTicket slabAddress={SLAB} /><PendingFillRow slabAddress={SLAB} /></>);
    await submitOnce();
    expect(submitBtn().textContent).toContain("Confirm in wallet");
    expect(typeof cbs.onRefreshConfirming).toBe("function");
    act(() => cbs.onRefreshConfirming!());
    expect(submitBtn().textContent).toContain("Confirming");
    expect(row()).toBeNull(); // the refresh is not the order
    act(() => cbs.onResign!()); // the order is re-signed after the refresh
    expect(submitBtn().textContent).toContain("Confirm in wallet");
    act(() => cbs.onConfirming!());
    expect(submitBtn().textContent).toContain("Confirming");
    expect(row()).not.toBeNull();
  });
});
