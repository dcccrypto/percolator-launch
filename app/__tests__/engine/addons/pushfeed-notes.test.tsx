// @vitest-environment happy-dom
/** Every list and page that names a user-token market shows its short mint, its flags and its warnings; the ticket holds back opening, never closing. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, within, fireEvent } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { companions } from "@percolator/lean";
import { fixtureLimits } from "./limits-fixture";
import { visibleItems } from "@/lib/engine/addons/views/read";
import { nameWithNotes } from "@/components/lean/addons/UserTokenNotes";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import LeanTrader from "@/components/lean/app/pages/LeanTrader";
import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";

const { riskController: RC } = companions;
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

vi.mock("@/components/lean/addons/SeatTicket", () => ({ SeatTicket: () => <div data-testid="seat-ticket" />, SeatMoney: () => null }));
vi.mock("next/navigation", () => ({ useParams: () => ({ wallet: params.wallet }), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: state.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, lpResults: [], pressCount: 0 }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  useLeanAccount: () => ({ wallet: me, quoteDecimals: 6 }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions") };
});

import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import LeanHomeMarkets from "@/components/lean/app/pages/LeanHomeMarkets";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";

beforeEach(() => { state.items = [mk({ priceCheck: "far", oiCapAbove: true })]; });
afterEach(() => { cleanup(); __forgetTypedForTest(); params.wallet = undefined; });

const both = (el: HTMLElement) => {
  expect(el.textContent).toContain(`mint ${short}`);
  expect(el.textContent).toContain("can freeze");
  expect(within(el).getByTestId("market-warning").textContent).toBe("Warning: price is catching up");
};

describe("lists", () => {
  it("Markets row: warning, and Closes only instead of Trading", () => {
    render(<LeanMarkets />);
    both(screen.getByTestId("lean-market-row"));
    expect(screen.getByTestId("market-status").textContent).toBe("Closes only");
  });
  it.each(["old", "no-price"] as const)("a market whose price stopped (%s) reads Paused: closing needs a price too", (priceCheck) => {
    state.items = [mk({ priceCheck })]; render(<LeanMarkets />);
    expect(screen.getByTestId("market-status").textContent).toBe("Paused");
  });
  it("My markets card", () => { render(<LeanMyMarkets />); both(screen.getByTestId(`lean-my-market-${K(1).toBase58()}`)); });
  it("Portfolio, markets you launched", () => { render(<LeanPortfolio />); both(screen.getByTestId(`lean-my-market-${K(1).toBase58()}`)); });
  it("the home list keeps it out while a normal market can be shown", () => {
    state.items = [mk({ priceCheck: "far" }), mk({ address: K(2), mint: undefined })];
    render(<LeanHomeMarkets />);
    expect(screen.getAllByTestId("lean-market-row").map((x) => x.getAttribute("data-market"))).toEqual([K(2).toBase58()]);
  });
});

describe("more places that name it", () => {
  it("the trader page's launched markets", () => { params.wallet = me.toBase58(); render(<LeanTrader />); both(screen.getByTestId("lean-trader-created-row")); });
  it("tables that hold the name as words", () => {
    expect(nameWithNotes("1MBONK-PERP", state.items[0])).toBe(`1MBONK-PERP · mint ${short} · can freeze · price is catching up`);
    expect(nameWithNotes("BTC-PERP", mk({ mint: undefined }))).toBe("BTC-PERP");
  });
});

describe("an empty list that may be missing a market is never called empty", () => {
  // nothing is visible, and the read recorded that a market (keyed here by the wallet's own key, so the wallet pages see it too) could not be checked
  const unread = () => visibleItems([mk({ address: me, unlisted: true, bySeat: true, walletUnknown: true, lpAuth: null })], me);
  it.each<[string, () => unknown, string, RegExp]>([
    ["/markets", () => render(<LeanMarkets />), "lean-markets-empty", /could not be loaded/],
    ["/trade", () => render(<LeanTrade />), "lean-trade-not-found", /could not be loaded/],
    ["portfolio", () => render(<LeanPortfolio />), "lean-my-markets-incomplete", /Could not load/],
    ["trader", () => { params.wallet = me.toBase58(); return render(<LeanTrader />); }, "lean-trader-created-unread", /could not be loaded/],
    ["analytics", () => render(<LeanAnalytics />), "lean-analytics-unread", /could not be loaded/],
  ])("%s", (_n, show, id, words) => {
    state.items = unread();
    show();
    expect(screen.getByTestId(id).textContent).toMatch(words);
  });
});

describe("/trade", () => {
  it("says why over the chart and names it", () => {
    state.items = [mk({ priceCheck: "old", bySeat: true, seat: null })];
    render(<LeanTrade market={K(1).toBase58()} />);
    expect(screen.getByTestId("lean-price-warning").textContent).toContain("No fresh price on chain right now");
    expect(screen.queryByTestId("market-warning")).toBeNull(); // the line above it says it: one reason is said once
  });
  it("with price servers the ticket says it, not a line above that moves the buttons; other reasons stay above", () => {
    state.items = [mk({ priceCheck: "far", bySeat: true, seat: null })]; render(<LeanTrade market={K(1).toBase58()} />); expect(screen.getByTestId("seat-ticket")).toBeTruthy();
    expect(screen.queryByTestId("lean-price-warning")).toBeNull(); expect(screen.queryByTestId("market-warning")).toBeNull(); cleanup();
    state.items = [mk({ priceCheck: "halted", bySeat: true, seat: null })]; render(<LeanTrade market={K(1).toBase58()} />); expect(screen.getByTestId("lean-price-warning").textContent).toContain(RC.REFUSAL_TEXT.halted);
  });
  it("a second reason, not listed, gets its short word", () => {
    state.items = [mk({ priceCheck: "halted", unlisted: true, bySeat: true, seat: null })]; render(<LeanTrade market={K(1).toBase58()} />);
    expect(screen.getByTestId("lean-price-warning").textContent).toContain(RC.REFUSAL_TEXT.halted); expect(screen.getByTestId("market-warning").textContent).toBe("Warning: not listed");
  });
  it("a pool that we let in by name: one true sentence over the chart, and the order box as ever. No such sentence anywhere else", () => {
    state.items = [mk({ mint: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", oneOwner: true, bySeat: true, seat: null })]; render(<LeanTrade market={K(1).toBase58()} />); expect(screen.getByTestId("lean-one-owner").textContent).toBe("One owner (a multisig) holds most of the pool that this price comes from, and could empty it.");
    expect(screen.getByTestId("seat-ticket")).toBeTruthy(); expect(screen.queryByTestId("lean-price-warning")).toBeNull(); cleanup();
    state.items = [mk({ mint: "CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp", oneOwner: true, bySeat: true, seat: null })]; render(<LeanTrade market={K(1).toBase58()} />); expect(screen.getByTestId("lean-one-owner").textContent).toBe("One owner or a few hold most of a pool behind this price, and could empty it.");
    expect(screen.getByTestId("seat-ticket")).toBeTruthy(); cleanup();
    state.items = [mk({ bySeat: true, seat: null })]; render(<LeanTrade market={K(1).toBase58()} />); expect(screen.queryByTestId("lean-one-owner")).toBeNull();
  });
  it("a market near its feed has no warning over it", () => {
    state.items = [mk({ bySeat: true, seat: null })];
    render(<LeanTrade market={K(1).toBase58()} />);
    expect(screen.getByTestId("seat-ticket")).toBeTruthy();
    expect(screen.queryByTestId("lean-price-warning")).toBeNull();
    expect(screen.queryByTestId("market-warning")).toBeNull();
  });
  it("with no market in the address it opens a normal one first", () => {
    state.items = [mk({ priceCheck: "no-price" }), mk({ address: K(2) })];
    render(<LeanTrade />);
    expect(screen.getByTestId("lean-market-select").getAttribute("data-value")).toBe(K(2).toBase58());
    fireEvent.click(screen.getByTestId("lean-market-select-open"));
    const row = (i: number) => screen.getAllByTestId("lean-market-option").find((o) => o.getAttribute("data-value") === K(i).toBase58())!;
    expect(row(2).getAttribute("aria-current")).toBe("page"); expect(row(2).textContent).not.toContain("Closes only"); expect(row(1).textContent).toContain("Closes only");
  });
});
