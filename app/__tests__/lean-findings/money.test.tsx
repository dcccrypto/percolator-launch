// @vitest-environment happy-dom
/**
 * What the page must never do: (money shown wrong).
 * Each test asserts the EXPECTED correct behavior.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

const mocks = vi.hoisted(() => ({
  markets: [] as unknown[],
  trades: [] as unknown[],
  wallet: null as PublicKey | null,
  account: null as unknown,
  tokenBalance: 0n as bigint | null,
}));

vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }) }));
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: mocks.wallet, signTransaction: async (t: unknown) => t }),
  useConnectionCompat: () => ({ connection: {} }),
}));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ error: null, adapter: {}, connection: undefined, addons: { ctx: null, caps: { tokenMarkets: true }, loaded: true } }),
  useLeanAccount: () => ({ wallet: mocks.wallet, account: mocks.account, tokenBalance: mocks.tokenBalance, quoteDecimals: 6, actions: { busy: null, status: null, error: null }, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: mocks.markets, early: undefined, error: null, addonsError: null, busy: null, status: null, actionError: null, refresh: async () => {}, lpResults: [], pressCount: 0, dismissLpResult: () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({
  useIndexerTrades: () => ({ rows: mocks.trades, error: null, enabled: true }),
  useIndexerEvents: () => ({ rows: [], error: null, enabled: true }),
}));
vi.mock("@/hooks/lean/useIndexStats", async (orig) => ({ ...(await orig<object>()),
  useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }),
}));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (o) => ({
  ...(await o<object>()),
  useLivePrices: () => (it: { markPrice: bigint }) => ({ px: it.markPrice, state: "none" }),
  useLivePrice: (it: { markPrice: bigint }) => ({ px: it.markPrice, state: "none" }),
  sinceRead: () => 0n,
  liqAway: () => null,
}));

import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";
import LeanDashboard from "@/components/lean/app/pages/LeanDashboard";
import { EXIT_WINDOW_TEXT, limitsView, limitsLines, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import type { MarketItem } from "@/lib/engine/addons/views/read";

afterEach(() => {
  cleanup();
  mocks.markets = [];
  mocks.trades = [];
  mocks.wallet = null;
  mocks.account = null;
});

describe("money shown wrong", () => {
  it("readMarketItems/MarketInfo must respect tokenPrice.capUsd when reporting tradable room and crowding fee", () => {
    // Pool has $10,000 LP equity => poolRoom = $2,000/side, BUT the token's own DEX pools cap OI at $250/side,
    // and $200 of longs are already open (leaving only $50 of room and triggering crowding fee!).
    // readMarketItems (views/read.ts:253,261-264) builds `limitsInput` and `limits` WITHOUT passing `tokenPrice.capUsd`.
    const baseInput: LimitsInput = {
      ...fixtureLimits,
      lpEquity: 10_000n * U,
      lpSigned: -2n * U, // $200 short LP => $200 user long open at $100 mark
      book: { loss: 0n, closeWinners: false },
      cfg: { ...fixtureLimits.cfg, spreadBps: 100n, utilMaxBps: 200n, kinkBps: 5_000n, rcLong: 2n * U, rcShort: 0n },
      market: { ...fixtureLimits.market, markPrice: 100n * U, oiLong: 2n * U, oiShort: 2n * U, rawBasisLong: 2n * U, rawBasisShort: 2n * U },
      // capUsd omitted — exactly what readMarketItems produces at views/read.ts:253,264
    };
    const capUsd = 250n * U;
    const wrongLimits = limitsView(baseInput); // what views/read.ts:264 puts on MarketItem
    const trueLimits = limitsView({ ...baseInput, capUsd });

    // Sanity: true remaining buy room is $50 (0.5 units), NOT $1,800 (18 units)
    expect((trueLimits.roomBuy * 100n * U) / U).toBe(50n * U);
    expect(trueLimits.utilBuyBps).toBeGreaterThan(0n);

    const it0 = {
      address: k(),
      label: "MEME",
      asset: "MEME",
      mint: k().toBase58(),
      markPrice: 100n * U,
      funding: { kind: "none" },
      relayCfg: null,
      limits: wrongLimits,
      limitsInput: baseInput,
      riskCfg: k(),
      position: null,
      nowSlot: baseInput.nowSlot,
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
      tokenPrice: { price: 100n * U, ageSlots: 2n, capUsd },
      bySeat: true,
      trading: { stage: "ready", lpEquity: 10_000n * U, lpAuth: k() },
    } as unknown as MarketItem;

    render(<MarketInfo it={it0} m={{ busy: null } as never} />);
    const roomText = screen.getByTestId("info-room").textContent ?? "";
    const limitsText = screen.getByTestId("lean-limits").textContent ?? "";

    // Expected: MarketInfo shows <= $50 remaining room (matching the $250 cap), NOT $1,800!
    expect(roomText).toContain("$50");
    expect(roomText).not.toContain("$1,800");
    expect(limitsText).toMatch(/Size cost now: from [\d.]+% on buys, from 0% on sells/);
    // one name, and behind the "?" the rule with this market's own figures
    expect(screen.getByTestId("info-cost").textContent).toMatch(/size cost of up to [\d.]+%\. To close: no fee, no spread, no size cost/);
    expect(screen.getByTestId("info-cost").textContent).toMatch(/Size cost: Above .+ of a side's room, bigger orders cost more, up to [\d.]+%\. A smaller order costs less\./);
    expect(screen.getByTestId("lean-market-info").textContent).not.toMatch(/crowding|busy-market/i);

    // a market whose fills the pool answers for: said beforehand that others can close a position, and nothing about finding another trader
    expect(screen.getByTestId("info-others-close").textContent).toContain("closed without its owner");
    expect(limitsText).toContain("You can close at any time, without a spread or a fee.");
    expect(limitsText).not.toContain(EXIT_WINDOW_TEXT);
    cleanup();
    const { book: _b, ...plain } = baseInput;
    render(<MarketInfo it={{ ...it0, limits: limitsView(plain), limitsInput: plain } as MarketItem} m={{ busy: null } as never} />);
    expect(screen.queryByTestId("info-others-close")).toBeNull();
    expect(screen.getByTestId("lean-limits").textContent).toContain(EXIT_WINDOW_TEXT);
  });

  it("LeanAnalytics PriceLine must show per-token prices on 1,000-token (unitExp=-9) markets and 12.5% closeLine MM", () => {
    const mkt = k();
    // 1,000-token market: 1 token = $0.50, 1 market unit (1,000 tokens) = $500.
    // Indexer trades store price per market unit ($500), exactly as HistoryTable divides by tokensPer(it) at shared.tsx:420.
    const it0 = {
      address: mkt,
      label: "FARTCOIN",
      asset: "FARTCOIN",
      displaySymbol: "1000FARTCOIN",
      unitExp: -9,
      mint: k().toBase58(),
      markPrice: 500n * U, // $500 per 1000 tokens = $0.50 per token
      funding: { kind: "none" },
      relayCfg: null,
      limits: limitsView({ ...fixtureLimits, book: { loss: 0n, closeWinners: false } }),
      limitsInput: { ...fixtureLimits, book: { loss: 0n, closeWinners: false } },
      riskCfg: k(),
      position: null,
      nowSlot: 1000n,
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
      bySeat: true,
      status: 0,
      trading: { stage: "ready", lpEquity: 1000n * U, lpAuth: k() },
    } as unknown as MarketItem;
    mocks.markets = [it0];
    const now = Date.now();
    mocks.trades = [
      { tx_signature: "sig1", slab_address: mkt.toBase58(), side: "long", size: "1000000", price: 500, created_at: new Date(now - 60_000).toISOString(), leg_index: 0, kind: "trade" },
      { tx_signature: "sig2", slab_address: mkt.toBase58(), side: "short", size: "1000000", price: 520, created_at: new Date(now - 30_000).toISOString(), leg_index: 0, kind: "trade" },
    ];

    render(<LeanAnalytics market={mkt.toBase58()} />);

    // Mark stat correctly displays $0.5 (per token)
    expect(screen.getByTestId("lean-analytics-mark").textContent).toBe("$0.5");
    // Expected: PriceLine low/high must be per token ($0.5 / $0.52), NOT 1,000x too high ($500 / $520)!
    const pricePanel = screen.getByTestId("lean-analytics-price").textContent ?? "";
    expect(pricePanel).toContain("low $0.5");
    expect(pricePanel).not.toContain("low $500");
    // Expected: Margins on a user-token seat show the real 12.5% closeLine, NOT 10.0%
    expect(screen.getByTestId("lean-analytics-margins").textContent).toContain("12.5%");
  });

  it("LeanDashboard must show a seated trader's real seat equity instead of 'no account yet' above their open positions", () => {
    const me = k(), mkt = k();
    mocks.wallet = me;
    mocks.account = null; // seat traders have no legacy single Core account
    mocks.markets = [{
      address: mkt,
      label: "BONK",
      asset: "BONK",
      markPrice: 100n * U,
      funding: { kind: "none" },
      relayCfg: null,
      limits: null,
      limitsInput: null,
      riskCfg: k(),
      position: { side: "long", notional: 200n * U },
      nowSlot: 1000n,
      bySeat: true,
      status: 0,
      seat: {
        address: k(),
        seat: { seq: 1n, asked: false, forced: false, keys: [], portfolio: k() },
        account: {
          address: k(), owner: me, equity: 500n * U, capital: 400n * U, lockedMargin: 100n * U,
          totalMaintenanceMargin: 25n * U, totalInitialMargin: 40n * U, bookedFlat: 0n,
          positions: [{ marketId: "BONK", symbol: "BONK", side: "long", size: 2n * U, rawSize: 2n * U, closeSize: 2n * U, notional: 200n * U, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 25n * U, marketAddress: mkt.toBase58() }],
        },
      },
    }];

    render(<LeanDashboard />);
    // Open positions shows 1, so summary must NOT claim "no account yet" / "–" for equity & collateral
    expect(screen.getByTestId("lean-summary-positions").textContent).toBe("1");
    expect(screen.getByTestId("lean-summary-collateral").textContent).not.toBe("no account yet");
    expect(screen.getByTestId("lean-summary-equity").textContent).not.toBe("–");
  });
});
