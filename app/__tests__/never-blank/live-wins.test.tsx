// @vitest-environment happy-dom
/** never-blank-1225: a market that was really read keeps its ticket and its Close when another part of the list is refused. The saved list fills gaps; it never replaces what was read. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, act, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n;
const addr = new PublicKey("11111111111111111111111111111112");
const me = Keypair.generate().publicKey;
const rcfg = Keypair.generate().publicKey;

const h = vi.hoisted(() => ({
  byWallet: true,
  away: false,
  closeCalls: 0,
  askCloseCalls: 0,
  live: [] as unknown[],
  saved: [] as unknown[],
}));

const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: (100n << 16n) | (100n << 32n), oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };

const seatView = {
  address: Keypair.generate().publicKey,
  slot: 1040n,
  seat: {
    owner: me,
    portfolio: Keypair.generate().publicKey,
    seq: 1n,
    asked: false,
    forced: false,
    askSlot: 0n,
    askQty: 0n,
    keys: [],
  },
  account: {
    address: Keypair.generate().publicKey,
    equity: 200n * U,
    capital: 190n * U,
    lockedMargin: 10n * U,
    totalInitialMargin: 10n * U,
    totalMaintenanceMargin: 5n * U,
    positions: [{
      marketAddress: addr.toBase58(),
      marketId: "TEST",
      side: "long" as const,
      size: 1n * U,
      notional: 100n * U,
      entryPrice: 100n * U,
      markPrice: 100n * U,
      unrealizedPnl: 0n,
      closeSize: 1n * U,
      health: null,
    }],
    healthState: null,
  },
};

const item = {
  address: addr,
  label: "TEST",
  asset: "TEST",
  markPrice: 100n * U,
  funding: fundingView(relay, fm, 1040n),
  relayCfg: null,
  limits: limitsView(fixtureLimits),
  limitsInput: fixtureLimits,
  riskCfg: rcfg,
  nowSlot: 1040n,
  position: { side: "long" as const, notional: 100n * U },
  bySeat: true as const,
  seat: seatView,
  creator: me,
  margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 0n, markPrice: 100n * U, maxMoveBps: 5n },
  trading: tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 5000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never),
};

vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null }));
vi.mock("@/hooks/lean/useIndexStats", async (orig) => ({ ...(await orig<object>()), useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({
  ...(await orig<object>()),
  readMarketItems: async () => h.live,
  visibleItems: (x: unknown[]) => x,
  listIncomplete: (x: unknown) => x === h.live, // the live list is short: some other part of it was refused
  listPartial: () => false,
  feedUnchecked: () => false,
  closedMarketsOf: () => [],
  uncheckedKey: () => "",
}));
vi.mock("@/hooks/lean/addons/useLivePrice", async (orig) => ({
  ...(await orig<object>()),
  useLivePrices: () => () => undefined,
  useLivePrice: () => ({ px: 100n * 1_000_000n, state: "live" as const }),
  sinceRead: () => 0n,
}));
vi.mock("@/hooks/lean/addons/useSeat", () => ({
  useSeat: (): SeatDesk => ({
    view: seatView as never,
    readError: null,
    lane: { alive: h.away ? 0 : 3, away: h.away, slot: 1040n, prices: h.away ? [] : [100n * U, 100n * U, 100n * U], capUsd: 100_000n * U, minUsd: 5n * U },
    mayTrade: true,
    knows: true,
    myKey: Keypair.generate().publicKey,
    busy: null,
    status: null,
    enter: async () => true,
    trade: async () => true,
    close: async () => { h.closeCalls++; return false; },
    far: null,
    dropFar: () => {},
    byWallet: h.byWallet,
    stuck: false,
    under: null,
    leave: async () => true,
    removeKey: async () => true,
    askClose: async () => { h.askCloseCalls++; return true; },
    settleClose: async () => true,
    dropClose: async () => true,
    clear: async () => true,
    end: async () => true,
  }),
}));
vi.mock("@/components/lean/app/LeanAppProvider", async () => {
  const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: {} }, accountHint: () => null, findAccount: async () => null, isTransientError: () => false, explainError: () => "x" } } as never;
  return {
    useLeanApp: () => ({ adapter: { seatsOnly: true }, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx, error: null } }),
    useLeanMarkets: () => ({ items: h.live, early: h.saved, earlyAt: Date.now() - 60_000, failing: true, error: "Upstream RPC request failed", addonsError: null, refresh: async () => {}, busy: null, status: null, actionError: null }),
    useLeanAccount: () => ({ actions: { busy: null, status: null, error: null, deposit: async () => {}, withdraw: async () => {} }, wallet: me, quoteDecimals: 6, tokenBalance: 500n * U, refresh: async () => {}, account: null }),
    useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  };
});

import LeanTrade from "@/components/lean/app/pages/LeanTrade";

const other = (n: number) => ({ ...item, address: Keypair.generate().publicKey, label: `OTHER${n}`, asset: `OTHER${n}`, position: null, bySeat: undefined, seat: undefined });
/** the saved copy of her market, as the provider keeps it: no seat, no position, wallet not read */
const savedCopy = () => ({ ...item, position: null, seat: undefined, bySeat: undefined, walletUnknown: true });
const page = async () => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanTrade market={addr.toBase58()} /></SWRConfig>); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); };

afterEach(() => { cleanup(); h.live = []; h.saved = []; });

describe("a short live list beside a fuller saved one", () => {
  it("her market was read: the ticket and both ways to close are there", async () => {
    h.byWallet = false; // the servers take closes: the quick one is offered too
    h.live = [item]; h.saved = [other(1), savedCopy(), other(2)];
    await page();
    expect(screen.queryByTestId("lean-look-market")).toBeNull();
    for (const way of ["seat-open-close", "lean-position-close"]) {
      fireEvent.click(screen.getByTestId(way));
      const sheet = within(screen.getByTestId("close-here"));
      expect(sheet.getByTestId("seat-close")).toBeTruthy();
      fireEvent.click(sheet.getByRole("button", { name: "Close" }));
    }
  });
  it("control: her market was not read: the saved one is shown to look at, with no ticket", async () => {
    h.live = [other(1)]; h.saved = [other(1), savedCopy(), other(2)];
    await page();
    expect(screen.getByTestId("lean-look-market")).toBeTruthy();
    for (const id of ["seat-close", "seat-open-close", "lean-position-close"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(screen.queryByTestId("lean-trade-side")).toBeNull();
  });
});
