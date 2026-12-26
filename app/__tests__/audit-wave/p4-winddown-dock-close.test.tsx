// @vitest-environment happy-dom
/**
 * Persona 4: Depositor/trader wanting out on the worst day (market in wind-down status=1, or ADL'd nothingLeft closeSize=0).
 * On /trade/<market>, SeatClose checks `waysHere()` and offers "Take it out" (`d.clear()`),
 * but `Dock` (`LeanTrade.tsx:180`) still passes `closer.run = () => d.close(it.markPrice)` to `PositionsTable`,
 * so clicking "Close" in the Positions tab sends a fast-fill order that Core refuses instead of clearing the position.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { STATUS } from "@percolator/lean";

const h = vi.hoisted(() => ({
  wallet: null as PublicKey | null,
  item: null as unknown,
  seatDesk: null as unknown,
  closeCalls: 0,
  clearCalls: 0,
}));

vi.mock("next/navigation", () => ({ useParams: () => ({ slab: (h.item as { address: PublicKey }).address.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => `/trade/${(h.item as { address: PublicKey }).address.toBase58()}` }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => <div data-testid="mock-chart" /> }));
vi.mock("@/components/lean/app/trade/MarketBar", async (o) => ({ ...(await o<object>()), MarketBar: () => <div data-testid="mock-bar" /> }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (o) => ({
  ...(await o<object>()),
  useLivePrices: () => () => ({ px: 100_000_000n, state: "live" as const }),
  useLivePrice: () => ({ px: 100_000_000n, state: "live" as const }),
  sinceRead: () => 0n,
}));
vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: () => h.seatDesk }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: { seatsOnly: true }, info: { quoteMint: Keypair.generate().publicKey }, error: null, connection: {}, addons: { ctx: null, caps: { tokenMarkets: true }, error: null, loaded: true } }),
  useLeanAccount: () => ({ wallet: h.wallet, tokenBalance: 100_000_000n, account: null, actions: { busy: null }, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: [h.item], error: null, addonsError: null, busy: null, status: null, actionError: null, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = fixtureLimits.market.markPrice;

function setup(marketStatus: number, closeSize: bigint) {
  const wallet = Keypair.generate().publicKey;
  const addr = Keypair.generate().publicKey;
  const cfg = Keypair.generate().publicKey;
  const seatAddr = Keypair.generate().publicKey;
  h.wallet = wallet;
  h.closeCalls = 0;
  h.clearCalls = 0;
  const pos = { side: "long" as const, size: 5n * U, notional: 5n * P, pnl: 0n, closeSize, marketAddress: addr.toBase58(), marketId: addr.toBase58(), symbol: "BONK", maintenanceMargin: 50n * U };
  const seatView = {
    address: seatAddr,
    slot: 1000n,
    seat: { wallet, asked: false, askTime: 0n, askSlot: 0n, forced: false, askQty: 0n, keys: [], portfolio: seatAddr },
    account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [pos] },
    core: { portfolio: { legs: [] }, key: addr, market: { ...fixtureLimits.market, maxOi: 1000n * U, status: marketStatus, lastOracleSlot: 1000n, maxStaleness: 4500n }, slot: 1000n },
  };
  h.item = {
    address: addr, label: "BONK", asset: "BONK", markPrice: P, bySeat: true, riskCfg: cfg,
    seat: seatView, position: pos, status: marketStatus,
    coreState: { ...fixtureLimits.market, maxOi: 1000n * U, status: marketStatus, lastOracleSlot: 1000n, maxStaleness: 4500n },
    limitsInput: fixtureLimits,
    limits: limitsView(fixtureLimits),
    margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
    funding: { kind: "none", rule: "" }, trading: { stage: "ready", lpEquity: 1000n * U, lpAuth: wallet }, nowSlot: 1000n,
  };
  h.seatDesk = {
    view: seatView, readError: null,
    lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U },
    mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null, dropFar: () => {}, byWallet: false, under: null,
    enter: async () => true, trade: async () => true, leave: async () => true, removeKey: async () => true,
    askClose: async () => true, settleClose: async () => true, dropClose: async () => true, end: async () => true,
    close: async () => { h.closeCalls++; return true; },
    clear: async () => { h.clearCalls++; return true; },
  };
}

beforeEach(() => { __forgetTypedForTest(); });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("P4: Wind-down / nothingLeft market Positions tab Close button", () => {
  it("REPRO (Idea #15): on a wind-down (status=1) seat market, Positions tab Close button must NOT call fast-fill d.close()", () => {
    setup(STATUS.WINDDOWN, 5n * U);
    render(<LeanTrade />);
    // SeatClose on the right correctly shows "Take it out" (seat-clear), NOT seat-close
    expect(screen.getByTestId("seat-clear")).toBeTruthy();
    // Yet PositionsTable in the Dock shows a "Close" button that calls d.close() (fast-fill, refused on wind-down)!
    const dockClose = screen.queryByTestId("lean-position-close");
    if (dockClose) fireEvent.click(dockClose);
    // its sheet offers the same way out as the order box, and no close through the servers
    if (dockClose) { const sheet = within(screen.getByTestId("close-here")); expect(sheet.getByTestId("seat-clear")).toBeTruthy(); expect(sheet.queryByTestId("seat-close")).toBeNull(); }
    expect(h.closeCalls).toBe(0);
  });

  it("CONTROL (Idea #15): on an active (status=0) seat market with normal position, Positions tab Close button opens the close sheet, and its button calls d.close()", () => {
    setup(STATUS.ACTIVE, 5n * U);
    render(<LeanTrade />);
    const dockClose = screen.getByTestId("lean-position-close");
    fireEvent.click(dockClose); expect(h.closeCalls).toBe(0);
    fireEvent.click(within(screen.getByTestId("close-here")).getByTestId("seat-close"));
    expect(h.closeCalls).toBe(1);
  });

  it("a market launched a moment ago opens on a page that says it shows up shortly, not on a $0.00 ticket that calls it closed", async () => {
    const { missingLaunched, justLaunched, noteLaunched } = await import("@/lib/engine/addons/launcher/just-launched");
    setup(STATUS.ACTIVE, 5n * U); const creator = h.wallet!, market = Keypair.generate().publicKey;
    noteLaunched({ market, record: Keypair.generate().publicKey, creator, label: "PEPE", asset: null, price: 0n, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n } });
    h.item = missingLaunched([], justLaunched(), creator)[0]; h.seatDesk = { ...(h.seatDesk as object), view: null };
    render(<LeanTrade />);
    expect(screen.getByTestId("lean-trade-opening").textContent).toContain("within a few seconds");
    expect(screen.queryByText(/not open for trading/)).toBeNull();
  });
});
