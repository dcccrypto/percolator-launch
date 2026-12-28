// @vitest-environment happy-dom
/** /trade in the trading layout (ui-relaunch-1224): on a phone the chart and the two buttons, the ticket in a sheet; from 768 px chart, dock and the ticket in the right-hand column. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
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
  riskCfg: PublicKey.default, bySeat: true, seat: null, status: 0, position: null, nowSlot: 300n, creator: me, trading: ready, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n },
};

vi.mock("next/navigation", () => ({ useParams: () => ({ slab: addr.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [item], busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ wallet: null, quoteDecimals: 6 }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions") };
});

vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => <div data-testid="stub-chart" /> }));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
/** the window as it answers the page's media queries */
const windowIs = (phone: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: phone && q === "(max-width: 767px)", media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));

describe("/trade layout order", () => {
  it("from 768 px the chart, the dock and the ticket are in the page, the ticket in the right-hand column", async () => {
    windowIs(false);
    render(<LeanTrade market={addr.toBase58()} />);
    const side = screen.getByTestId("lean-trade-side"), chart = screen.getByTestId("stub-chart"), dock = screen.getByTestId("lean-dock");
    expect(before(chart, dock)).toBe(true);
    expect(before(dock, side)).toBe(true); // never behind the market's history
    const column = side.parentElement!, grid = column.parentElement!;
    expect(grid.className).toContain("grid-cols-[minmax(0,1fr)_308px]");
    expect(column.previousElementSibling!.contains(chart)).toBe(true);
    expect(column.previousElementSibling!.contains(dock)).toBe(true);
    expect(side.className).not.toMatch(/(^|\s)order-/);
    expect(side.querySelector('[data-testid="seat-ticket"]')).not.toBeNull();
    expect(screen.queryByTestId("lean-order-bar")).toBeNull();
    expect(await screen.findByTestId("lean-market-info")).toBeTruthy(); // its code comes when it is looked at
  });
  it("a phone gets the chart, then Long and Short; the ticket is in a sheet that a press opens on that side", async () => {
    windowIs(true);
    render(<LeanTrade market={addr.toBase58()} />);
    const bar = screen.getByTestId("lean-order-bar"), sheet = screen.getByTestId("ticket-sheet"), side = screen.getByTestId("lean-trade-side");
    expect(before(screen.getByTestId("stub-chart"), bar)).toBe(true);
    expect(bar.contains(screen.getByTestId("phone-long")) && bar.contains(screen.getByTestId("phone-short"))).toBe(true);
    expect(sheet.contains(side)).toBe(true);
    expect(side.querySelector('[data-testid="seat-ticket"]')).not.toBeNull();
    expect(sheet.hidden).toBe(true);
    const chosen = () => ["seat-side-long", "seat-side-short"].map((id) => screen.getByTestId(id).getAttribute("aria-checked"));
    fireEvent.click(screen.getByTestId("phone-short"));
    expect(sheet.hidden).toBe(false); expect(chosen()).toEqual(["false", "true"]);
    // the order lies over the lower part: the two buttons are gone while it is open, chart and ruler are not
    expect(screen.queryByTestId("lean-order-bar")).toBeNull(); expect(screen.getByTestId("stub-chart")).toBeTruthy(); expect(screen.getByTestId("chart-ruler")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" }); expect(sheet.hidden).toBe(true);
    fireEvent.click(screen.getByTestId("phone-long"));
    expect(sheet.hidden).toBe(false); expect(chosen()).toEqual(["true", "false"]);
    fireEvent.click(screen.getByTestId("ticket-sheet-close")); fireEvent.click(screen.getByTestId("phone-figures")); // vault, trades and rules are one press on the figures of the bar
    fireEvent.click(screen.getByTestId("phone-tab-pool"));
    expect(await screen.findByTestId("lean-market-info")).toBeTruthy(); // its code comes when it is looked at
  });
});
