// @vitest-environment happy-dom
/** Every list and page that names a user-token market shows its short mint, its flags and its warnings; the ticket holds back opening, never closing. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { LauncherMarketView } from "@/lib/engine/addons/launcher";
import { fixtureLimits } from "./limits-fixture";
import { visibleItems } from "@/lib/engine/addons/views/read";
import { nameWithNotes } from "@/components/lean/addons/UserTokenNotes";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import LeanTrader from "@/components/lean/app/pages/LeanTrader";
import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";

const U = 1_000_000n;
const K = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const me = K(9), mint = K(8).toBase58(), short = `${mint.slice(0, 4)}…${mint.slice(-4)}`;
const ready = tradingStateOf({ cfg: { rxLong: K(20), rxShort: K(21), lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const limitsInput = { ...fixtureLimits, market: { ...fixtureLimits.market }, taker: { signed: 0n, recSigned: 0n } };
const mk = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: K(1), label: "1MBONK", asset: "1MBONK", markPrice: 100n * U, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, limitsInput, riskCfg: PublicKey.default,
  position: null, nowSlot: 1n, creator: me, trading: ready, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, lpAuth: me, displaySymbol: "1MBONK", mint, unitExp: -12, flags: ["freezable"], ...o,
});
const state: { items: MarketItem[] } = { items: [] };
const params = vi.hoisted(() => ({ wallet: undefined as string | undefined }));
const close = vi.fn(), trade = vi.fn(async () => {});

vi.mock("next/navigation", () => ({ useParams: () => ({ wallet: params.wallet }), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: state.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, closePosition: close, trade, lpResults: [], pressCount: 0 }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null, account: { address: K(30), capital: 1000n * U, lockedMargin: 0n, totalInitialMargin: 0n, equity: 1000n * U, positions: [] } }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions"), AccountPanel: Stub("stub-account") };
});
vi.mock("@/components/lean/app/pages/LeanPortfolioParts", () => ({ AccountStats: () => null, useHashTab: () => ["markets", () => {}] }));

import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import LeanHomeMarkets from "@/components/lean/app/pages/LeanHomeMarkets";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";
import { LauncherMarketsTable } from "@/components/lean/addons/LauncherMarketsTable";
import { MarketLimitsCard } from "@/components/lean/addons/MarketLimitsPanel";

beforeEach(() => { state.items = [mk({ priceCheck: "far", oiCapAbove: true })]; });
afterEach(() => { cleanup(); __forgetTypedForTest(); params.wallet = undefined; });

const both = (el: HTMLElement) => {
  expect(el.textContent).toContain(`mint ${short}`);
  expect(el.textContent).toContain("can freeze");
  expect(within(el).getByTestId("market-warning").textContent).toBe("Warning: price far from the token's price · large open interest cap for this token");
};

describe("lists", () => {
  it("Markets row: warning, and Closes only instead of Trading", () => {
    render(<LeanMarkets />);
    both(screen.getByTestId("lean-market-row"));
    expect(screen.getByTestId("market-status").textContent).toBe("Closes only");
  });
  it("My markets card", () => { render(<LeanMyMarkets />); both(screen.getByTestId(`lean-my-market-${K(1).toBase58()}`)); });
  it("Portfolio, markets you launched", () => { render(<LeanPortfolio />); both(screen.getByTestId("lean-portfolio-market-row")); });
  it("the market card of /lean, with Buy off and the reason", () => {
    render(<MarketLimitsCard item={state.items[0]} busy={false} connected onTrade={() => {}} onClose={() => {}} />);
    both(screen.getByTestId(`limits-${K(1).toBase58().slice(0, 6)}`));
    expect((screen.getByTestId(`trade-buy-${K(1).toBase58().slice(0, 6)}`) as HTMLButtonElement).disabled).toBe(true);
  });
  it("the launcher table", () => {
    const row = { market: K(1), record: K(2), creator: me, marketId: 1n, verifiedLevel: 0, verified: false, status: "active", markPrice: 100n * U, tradeFeeBps: 10n, protocolBps: 0n, bufferBps: 0n, lpBps: 0n, creatorBps: 0n,
      oracleClass: 0, feedLabel: "1MBONK price feed", launchSlot: 1n, oracleCfg: K(3), user: { feed: K(4).toBase58(), mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: ["freezable"] }, priceCheck: "far", oiCapAbove: true } as LauncherMarketView;
    const r = render(<LauncherMarketsTable markets={[row]} />);
    both(r.getByTestId(`launcher-market-${K(1).toBase58()}`));
    cleanup();
    const none = render(<LauncherMarketsTable markets={[]} unchecked />);
    expect(none.getByTestId("launcher-markets-unchecked")).toBeTruthy();
    expect(none.queryByTestId("launcher-markets-empty")).toBeNull();
  });
  it("the home list keeps it out while a normal market can be shown", () => {
    state.items = [mk({ priceCheck: "far" }), mk({ address: K(2), mint: undefined })];
    render(<LeanHomeMarkets />);
    expect(screen.getAllByTestId("lean-market-row").map((x) => x.getAttribute("data-market"))).toEqual([K(2).toBase58()]);
  });
});

describe("more places that name it", () => {
  it("the trader page's launched markets", () => { params.wallet = me.toBase58(); render(<LeanTrader />); both(screen.getByTestId("lean-trader-created-row")); });
  it("tables that hold the name as words", () => {
    expect(nameWithNotes("1MBONK-PERP", state.items[0])).toBe(`1MBONK-PERP · mint ${short} · can freeze · price far from the token's price · large open interest cap for this token`);
    expect(nameWithNotes("BTC-PERP", mk({ mint: undefined }))).toBe("BTC-PERP");
  });
});

describe("an empty list that may be missing a market is never called empty", () => {
  // nothing is visible, and the read recorded that a market (keyed here by the wallet's own key, so the wallet pages see it too) could not be checked
  const unread = () => visibleItems([mk({ address: me, unlisted: true, positionUnknown: true, lpAuth: null })], me);
  it.each<[string, () => unknown, string, RegExp]>([
    ["/markets", () => render(<LeanMarkets />), "lean-markets-empty", /could not be loaded/],
    ["/trade", () => render(<LeanTrade />), "lean-trade-not-found", /could not be loaded/],
    ["portfolio", () => render(<LeanPortfolio />), "lean-portfolio-markets-unread", /could not be loaded/],
    ["trader", () => { params.wallet = me.toBase58(); return render(<LeanTrader />); }, "lean-trader-created-unread", /could not be loaded/],
    ["analytics", () => render(<LeanAnalytics />), "lean-analytics-unread", /could not be loaded/],
  ])("%s", (_n, show, id, words) => {
    state.items = unread();
    show();
    expect(screen.getByTestId(id).textContent).toMatch(words);
  });
});

describe("/trade", () => {
  const open = () => screen.getByTestId("lean-open-submit") as HTMLButtonElement;
  it("says why, names it in the header, holds Long and Short, and leaves Close on", () => {
    state.items = [mk({ priceCheck: "far", position: { side: "long", notional: 100n * U } })];
    render(<LeanTrade market={K(1).toBase58()} />); fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: "0.01" } });
    expect(screen.getByTestId("lean-price-warning").textContent).toContain("still far from the token's price. Opening is paused until it catches up.");
    expect(screen.getByTestId("market-warning").textContent).toContain("price far");
    expect(open().disabled).toBe(true);
    expect(screen.getByTestId("lean-ticket-block").textContent).toContain("Opening is paused");
    fireEvent.click(screen.getByTestId("lean-side-short"));
    expect(open().disabled).toBe(true);
    const c = screen.getByTestId("lean-close-position") as HTMLButtonElement;
    expect(c.disabled).toBe(false);
    fireEvent.click(c);
    expect(close).toHaveBeenCalled();
  });
  it("a market near its feed trades as usual", () => {
    state.items = [mk()];
    render(<LeanTrade market={K(1).toBase58()} />); fireEvent.change(screen.getByTestId("lean-size-input"), { target: { value: "0.01" } });
    expect(screen.queryByTestId("lean-price-warning")).toBeNull();
    expect(screen.queryByTestId("market-warning")).toBeNull();
    expect(open().disabled).toBe(false);
  });
  it("with no market in the address it opens a normal one first", () => {
    state.items = [mk({ priceCheck: "no-price" }), mk({ address: K(2) })];
    render(<LeanTrade />);
    expect(screen.getByTestId("lean-market-select").getAttribute("data-value")).toBe(K(2).toBase58());
    expect(screen.getByTestId("lean-market-select").textContent).toContain("(closes only)");
  });
});
