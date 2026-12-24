/**
 * Longtail council note 4 (fresh council 2026-12-09): an order on the Open tab that only reduces the position is a close.
 * It must fetch the forClose spot-proof tail (trade({ exit: true })) and read as a close when refused (162 / 104).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  bandView: null as unknown,
  scanPending: false,
  useWalletCompat: vi.fn(),
  useConnectionCompat: vi.fn(),
  useUserAccount: vi.fn(),
  useSlabState: vi.fn(),
  useEngineState: vi.fn(),
  initUser: vi.fn(),
  fund: vi.fn(),
  trade: vi.fn(),
  closePosition: vi.fn(),
  rawSnap: vi.fn(() => null as unknown),
  closable: vi.fn(() => ({ closable: false }) as { closable: boolean }),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: mocks.useWalletCompat, useConnectionCompat: mocks.useConnectionCompat }));
vi.mock("@/hooks/useUserAccount", () => ({ useUserAccount: mocks.useUserAccount, useUserAccountScanPending: () => mocks.scanPending }));
vi.mock("@/components/providers/SlabProvider", () => ({ useSlabState: mocks.useSlabState }));
vi.mock("@/hooks/useEngineState", () => ({ useEngineState: mocks.useEngineState }));
vi.mock("@/hooks/useInitUser", () => ({ useInitUser: () => ({ initUser: mocks.initUser, loading: false, error: null }) }));
vi.mock("@/hooks/useFirstTrade", () => ({ useFirstTrade: () => ({ fundAndTrade: mocks.fund, loading: false }) }));
vi.mock("@solana/spl-token", () => ({ getAssociatedTokenAddressSync: vi.fn(() => new PublicKey("11111111111111111111111111111111")) }));
vi.mock("@/hooks/useTrade", () => ({ useTrade: () => ({ trade: mocks.trade, loading: false, error: null }), prewarmTradeSubmission: vi.fn() }));
vi.mock("@/hooks/useBandRentView", () => ({ useBandRentView: () => mocks.bandView }));
vi.mock("@/hooks/useMarketFillCap", () => ({ useMarketFillCap: () => null }));
vi.mock("@/hooks/useTokenMeta", () => ({ useTokenMeta: () => ({ symbol: "USDC", decimals: 6 }) }));
vi.mock("@/hooks/useMarketInfo", () => ({ useMarketInfo: () => ({ market: { symbol: "SOL-PERP", max_leverage: 10 } }) }));
vi.mock("@/hooks/useOracleFreshness", () => ({ useOracleFreshness: () => ({ isStale: false, stale: false }) }));
vi.mock("@/hooks/useEngineFreshness", () => ({ useEngineFreshness: () => ({ engineStale: false }) }));
vi.mock("@/hooks/usePrivySafe", () => ({ usePrivyLogin: () => vi.fn(), usePrivyAvailable: () => false }));
vi.mock("@/hooks/useWalletAdapterAvailable", () => ({ useWalletAdapterAvailable: () => true }));
vi.mock("@/lib/mock-mode", () => ({ isMockMode: () => false }));
vi.mock("@/lib/priceStore/priceStore", async (orig) => ({ ...(await orig<object>()), getLivePriceSnapshot: () => ({ priceUsd: 1, priceE6: 1_000_000n }) }));
vi.mock("@/lib/mock-trade-data", () => ({ isMockSlab: () => false, getMockUserAccountIdle: () => null, getMockUserAccount: () => null }));
vi.mock("@/lib/tx", () => ({ prewarmTxLanding: vi.fn() }));
vi.mock("@/components/trade/DepositWithdrawCard", () => ({ DepositWithdrawCard: () => <div data-testid="deposit-card" /> }));
vi.mock("@/components/trade/TradeConfirmationModal", () => ({
  TradeConfirmationModal: (p: { onConfirm: () => void }) => <button data-testid="confirm-trade" onClick={p.onConfirm}>confirm</button>,
}));
vi.mock("@/components/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/lib/userAccountScan", async (orig) => ({ ...(await orig<object>()), getPortfolioRawSnapshot: () => mocks.rawSnap() }));
vi.mock("@/lib/close-trading-account", async (orig) => ({ ...(await orig<object>()), isPortfolioClosable: () => mocks.closable() }));

vi.mock("@/hooks/useClosePosition", () => ({ useClosePosition: () => ({ closePosition: mocks.closePosition, prewarmClose: vi.fn(), loading: false, error: null }) }));
vi.mock("@/hooks/useLivePrice", () => ({ useLivePrice: () => ({ priceE6: 1_000_000n, priceUsd: 1 }) }));
vi.mock("@/hooks/useNftWrappedPosition", () => ({ useNftWrappedPosition: () => null }));

import { OrderTicket } from "@/components/trade/OrderTicket";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";


import { WRAPPER_ERR_V22 } from "@/lib/v22/wrapper-errors";
import { SPOT_GATE_COPY } from "@/lib/v22/lev-guard-copy";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { SpotProofUnavailableError } from "@/lib/v22/spot-gate";

const SLAB = "CjdnH8fTmxNMsuUevBt9VjSi87E3ESTcuWuoSrjUjvXE";
const MINT = new PublicKey("So11111111111111111111111111111111111111112");
const OWNER = new PublicKey("11111111111111111111111111111111");
const WRAPPER = resolveDevnetProgramIds().wrapper;

/** A pre-sign simulation refusal with a wrapper code (SimulationRefusal shape, as sendTx throws it). */
function refusal(code: number): Error {
  const e = new Error(`Transaction simulation failed: {"InstructionError":[2,{"Custom":${code}}]}\nProgram ${WRAPPER} failed: custom program error: 0x${code.toString(16)}`);
  return Object.assign(e, { name: "SimulationRefusal", code, programId: WRAPPER, logs: [`Program ${WRAPPER} failed: custom program error: 0x${code.toString(16)}`], instructionIndex: 2 });
}
const holding = (positionSize: bigint) =>
  mocks.useUserAccount.mockReturnValue({ idx: 3, pubkey: OWNER, account: { kind: 0, owner: OWNER, capital: 100_000_000n, positionSize, entryPrice: 1_000_000n, pnl: 0n, adlABasis: 1_000_000_000_000_000n } });

beforeEach(() => {
  vi.clearAllMocks();
  __setDevnetV22ForTest(true);
  mocks.rawSnap.mockReturnValue(null);
  mocks.closable.mockReturnValue({ closable: false });
  mocks.bandView = null;
  mocks.scanPending = false;
  mocks.useWalletCompat.mockReturnValue({ publicKey: OWNER, connected: true });
  mocks.useConnectionCompat.mockReturnValue({ connection: { getTokenAccountBalance: vi.fn().mockResolvedValue({ value: { amount: "12000000", decimals: 6 } }) } });
  mocks.useSlabState.mockReturnValue({
    accounts: [], config: { collateralMint: MINT, decimals: 6 }, header: null, refresh: vi.fn(), raw: null,
    adlFactors: { aLong: 1_000_000_000_000_000n, aShort: 1_000_000_000_000_000n },
    programId: new PublicKey("11111111111111111111111111111111"),
  });
  mocks.useEngineState.mockReturnValue({ engine: null, params: { initialMarginBps: 1000n, maintenanceMarginBps: 500n, tradingFeeBps: 30n }, insuranceBalance: 1_000_000n, totalOI: 0n, hasData: true });
  holding(40_000_000n); // long 40
});
afterEach(() => __setDevnetV22ForTest(null));

const submit = () => screen.getByTestId("trade-submit") as HTMLButtonElement;
async function place(dir: "long" | "short", amount: string) {
  render(<OrderTicket slabAddress={SLAB} />);
  await waitFor(() => expect(screen.queryAllByTestId("trade-mode-tab").length).toBe(2));
  fireEvent.click(screen.getAllByTestId("trade-mode-tab").find((t) => t.dataset.mode === "open")!);
  await waitFor(() => expect(screen.queryByTestId("trade-submit")).not.toBeNull());
  fireEvent.click(screen.getByTestId(`trade-side-${dir}`));
  fireEvent.change(screen.getByTestId("trade-size-input"), { target: { value: amount } });
  await act(async () => fireEvent.click(submit()));
  const confirm = screen.queryByTestId("confirm-trade");
  if (confirm) await act(async () => fireEvent.click(confirm));
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}
const line = () => screen.getByTestId("status-line-body").textContent ?? "";

describe("longtail note 4: a reducing order on the Open tab is a close (copy and spot-proof tail)", () => {
  it("reducing order (short 5 against long 40): trade() is called with exit:true so the close spot-proof tail is fetched", async () => {
    mocks.trade.mockResolvedValue("sig");
    await place("short", "5");
    expect(mocks.trade).toHaveBeenCalledTimes(1);
    expect(mocks.trade.mock.calls[0][0].exit).toBe(true);
  });
  it("CONTROL: an opening order (long 5 on long 40) is not flagged exit", async () => {
    mocks.trade.mockResolvedValue("sig");
    await place("long", "5");
    expect(mocks.trade).toHaveBeenCalledTimes(1);
    expect(mocks.trade.mock.calls[0][0].exit).toBeFalsy();
  });
  it("reducing order refused 162: close copy, never 'Closing still works'", async () => {
    mocks.trade.mockRejectedValue(refusal(WRAPPER_ERR_V22.SpotProofMissing));
    await place("short", "5");
    expect(line()).toBe(SPOT_GATE_COPY.proofMissingClose);
    expect(line()).not.toMatch(/Closing still works/);
  });
  it("CONTROL: opening order refused 162 keeps the open copy", async () => {
    mocks.trade.mockRejectedValue(refusal(WRAPPER_ERR_V22.SpotProofMissing));
    await place("long", "5");
    expect(line()).toBe(SPOT_GATE_COPY.proofMissing);
  });
  it("reducing order refused 104: says the close was not sent, never 'resumes shortly'", async () => {
    mocks.trade.mockRejectedValue(refusal(WRAPPER_ERR_V22.PriceBandPinned));
    await place("short", "5");
    expect(line()).not.toMatch(/resumes shortly/);
    expect(line()).toMatch(/close was not sent/i);
  });
  it("note 5: a reducing order the app refuses to build tail-less on a pinned market shows the close copy (refresh / retry), not trade copy", async () => {
    mocks.trade.mockRejectedValue(new SpotProofUnavailableError());
    await place("short", "5");
    const text = document.body.textContent ?? "";
    expect(text).toContain(SPOT_GATE_COPY.proofMissingClose);
    expect(text).not.toMatch(/Closing still works|resumes shortly/);
  });
});
