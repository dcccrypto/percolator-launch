// @vitest-environment happy-dom
/** /trade in the trading layout (ui-relaunch-1224): on a phone the chart, then the ticket, then the dock (positions, trades, info); from lg the ticket is the right-hand column. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const addr = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const ready = tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const item: MarketItem = {
  address: addr, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: null, position: null, nowSlot: 300n, creator: me, trading: ready, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n },
};

vi.mock("next/navigation", () => ({ useParams: () => ({ slab: addr.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [item], busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, account: null }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions"), AccountPanel: Stub("stub-account") };
});

vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => <div data-testid="stub-chart" /> }));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
afterEach(cleanup);

describe("/trade layout order", () => {
  it("a phone gets the chart, then the ticket, then the dock; from lg the ticket is the right-hand column", () => {
    render(<LeanTrade market={addr.toBase58()} />);
    const side = screen.getByTestId("lean-trade-side");
    const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(screen.getByTestId("stub-chart"), side)).toBe(true);
    expect(before(side, screen.getByTestId("lean-dock"))).toBe(true); // never behind the market's history
    expect(side.className).not.toMatch(/(^|\s)order-/);
    expect(side.className).toContain("lg:col-start-2");
    expect(side.querySelector('[data-testid="lean-ticket"]')).not.toBeNull();
    expect(screen.getByTestId("lean-market-info")).toBeTruthy();
  });
});
