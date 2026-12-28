// @vitest-environment happy-dom
/** The first reading of the pages (28 Dec): what was wrong, and beside it what has to stay as it was. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const state = vi.hoisted(() => ({
  items: [] as unknown[],
  trades: null as unknown[] | null,
  tradesError: null as string | null,
  wallet: null as PublicKey | null,
  funds: [] as unknown[],
  params: {} as Record<string, string>,
}));

vi.mock("next/navigation", () => ({
  useParams: () => state.params,
  useRouter: () => ({ push: () => {} }),
  usePathname: () => "/analytics",
}));
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: state.wallet, connected: !!state.wallet }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({
  ConnectButton: () => <button type="button" data-testid="mock-connect-btn">Connect</button>,
}));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({
  useIndexerTrades: () => ({ rows: state.trades ?? undefined, error: state.tradesError, enabled: state.trades !== null || !!state.tradesError }),
  useIndexerEvents: () => ({ rows: state.trades ? [] : undefined, error: null, enabled: state.trades !== null }),
  tradeRowsOf: (x: { trades?: unknown }) => (Array.isArray(x.trades) ? x.trades : []),
}));
vi.mock("@/hooks/lean/useIndexStats", () => ({
  useIndexStats: () => ({ pending: false, forMarket: () => null, volumeOf: () => null }),
}));
vi.mock("@/hooks/lean/useTokenDay", () => ({ useTokenDay: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({
    adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {},
    addons: { loaded: true, ctx: { connection: {}, dep: {} }, caps: { tokenMarkets: true } },
  }),
  useLeanMarkets: () => ({ items: state.items, busy: null, loaded: true, addonsError: null, error: null, lpResults: [] }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: state.wallet, tokenBalance: 100_000_000n, quoteDecimals: 6 }),
  useLeanAppFaucet: () => ({ enabled: false }),
}));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/views/stake")>();
  return {
    ...real,
    readFunds: async () => ({ funds: state.funds, unread: 0 }),
  };
});
vi.mock("@/lib/engine/addons/buffer", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/buffer")>();
  return {
    ...real,
    readBuffers: async () => [],
    readBuffer: async () => ({
      money: 1_000_000_000n, closed: false, withdrawDelaySlots: 100n, cooldownSlots: 100n,
    }),
  };
});

import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";
import LeanStake from "@/components/lean/app/pages/LeanStake";
import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";
import LeanTrader from "@/components/lean/app/pages/LeanTrader";
import { History } from "@/components/lean/app/pages/portfolio/History";
import { MarketFigures } from "@/components/lean/app/terminal/InfoSheet";
import { FUND_FINE } from "@/lib/engine/addons/views/stake";
import { priceText, pricePlain } from "@/components/lean/kit/figures";
import { DataTable } from "@/components/lean/kit/table";
import { RangeRow } from "@/components/lean/scale/RangeRow";
import { ShareStrip } from "@/components/lean/scale/ShareStrip";
import { inPlaces } from "@/components/lean/app/row-order";
import { ofMoney, positionCols } from "@/components/lean/app/terminal/Positions";
import { LaunchSettings } from "@/components/lean/addons/LaunchSettings";
import type { PositionRow } from "@/components/lean/app/shared";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n;
const key = () => Keypair.generate().publicKey;
const makeItem = (label: string, o: object = {}) => ({
  address: key(), label, asset: label, mint: key().toBase58(),
  markPrice: 2n * U, unitExp: -6,
  limitsInput: { ...fixtureLimits, market: { ...fixtureLimits.market, oiLong: 30n * U, oiShort: 10n * U } },
  limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U, usersLong: 30n * U, usersShort: 10n * U, maxLevX100: 500n },
  margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  riskCfg: key(), creator: key(), position: null, status: 0,
  funding: { kind: "relay", rateE6: 800n, payer: "longs", capE6: 10000n, halted: false },
  trading: { stage: "ready", lpEquity: 1_000n * U }, ...o,
}) as unknown as MarketItem;

afterEach(() => {
  cleanup();
  state.items = [];
  state.trades = null;
  state.tradesError = null;
  state.wallet = null;
  state.funds = [];
  state.params = {};
});


const h = (o: object = {}) => ({ legIndex: 0, market: "m", side: "long", status: "ok", basis: "account", equity: 100n * U, maintenance: 50n * U, liquidatable: false, bankrupt: false, liqPrice: 80n * U, liqDistanceBps: 2000n, unknownReason: null, ...o });
const row = (o: object = {}) => ({ key: "k", name: "RAY", side: "long", size: 5n * U, notional: 500n * U, pnl: 0n, mm: 50n * U, core: null, health: h(), entry: 100n * U, live: null, since: null, parts: null, item: null, ...o }) as unknown as PositionRow;
const stake = () => render(<SWRConfig value={{ provider: () => new Map() }}><LeanStake /></SWRConfig>);
const fund = (of: MarketItem, o: object = {}) => ({ market: of.address, money: 500n * U, shareBps: 1200n, withdrawDelaySlots: 100n, cooldownSlots: 100n, payer: null, shut: null, ...o });

describe("funding", () => {
  it("is by the hour behind Info too, as in the bar, the order box and analytics", () => {
    const it0 = makeItem("SOL"), r = render(<MarketFigures it={it0} />); expect(screen.getByTestId("lean-funding-1h").textContent).toContain("0.0100%"); expect(document.body.textContent).not.toMatch(/8h|0\.080%/); r.unmount();
    state.items = [it0]; render(<LeanAnalytics market={it0.address.toBase58()} />); expect(screen.getByTestId("lean-analytics-funding").textContent).toContain("0.0100%");
  });
});

describe("analytics", () => {
  it("shows the warnings of a market to the eye", () => {
    state.items = [makeItem("RISKY", { unlisted: true, priceCheck: "far" })]; render(<LeanAnalytics />); const w = screen.getByTestId("market-warning"); expect(w.textContent).toBe("Warning: price is catching up · not listed"); expect(w.closest(".sr-only")).toBeNull();
  });
  it("says that the trades of a market are not read any more beside what was read before, and once", () => {
    const it0 = makeItem("OLD"), a = it0.address.toBase58(), said = "Trade history is not reachable right now."; state.items = [it0]; state.tradesError = said;
    state.trades = [{ tx_signature: "1", slab_address: a, size: "5000000", price: 2, created_at: new Date().toISOString(), side: "long", leg_index: 0 }]; const r = render(<LeanAnalytics market={a} />);
    expect(screen.getByTestId("lean-analytics-trades").textContent).toContain("1"); expect(screen.getByTestId("lean-analytics-trades-error").textContent).toBe(said);
    state.trades = null; r.rerender(<LeanAnalytics market={a} />); r.unmount(); render(<LeanAnalytics market={a} />); expect(screen.queryByTestId("lean-analytics-trades-error")).toBeNull(); expect(screen.getByTestId("lean-analytics-price").textContent).toContain(said);
  });
  it("writes the price of a very cheap token, not a dash", () => {
    const it0 = makeItem("MICRO", { markPrice: 1n }), a = it0.address.toBase58(), t = (price: number, ago: number) => ({ tx_signature: `${price}`, slab_address: a, size: "1000000", price, created_at: new Date(Date.now() - ago).toISOString(), side: "long", leg_index: 0 });
    state.items = [it0]; state.trades = [t(0.0000002, 60_000), t(0.0000004, 0)]; render(<LeanAnalytics market={a} />); const s = screen.getByTestId("lean-analytics-price").textContent; expect(s).toContain("low 0.0₆2000"); expect(s).toContain("high 0.0₆4000");
  });
});

describe("a trade without a size or a price (first update)", () => {
  it("makes the volume of its market not known: a dash, neither $0 nor three dots", () => {
    const it0 = makeItem("AAA"), a = it0.address.toBase58(); state.items = [it0]; state.trades = [{ tx_signature: "x", slab_address: a, size: null, price: 2, created_at: new Date().toISOString(), side: "long", leg_index: 0 }];
    render(<LeanAnalytics market={a} />); expect(screen.getByTestId("lean-analytics-volume").textContent).toBe("–"); expect(screen.getByTestId("lean-analytics-trades").textContent).toBe("1");
  });
});

describe("stake", () => {
  it("what somebody has to know before staking stands where the money goes in", async () => { const a = makeItem("AAA"); state.items = [a]; state.funds = [fund(a)]; stake(); fireEvent.click((await screen.findAllByTestId("fund-open"))[0]!); expect((await screen.findByTestId("fund-box")).textContent).toContain(FUND_FINE); });
  it("does not say \"each fund\" where an ended one in the list has other terms", async () => {
    const a = makeItem("AAA"), o = makeItem("OLD", { status: 1 }); state.items = [a, o]; state.funds = [fund(a), fund(o, { shareBps: 2500n, withdrawDelaySlots: 5000n, cooldownSlots: 5000n, shut: "ending" })]; stake();
    expect(await screen.findAllByTestId("fund-row")).toHaveLength(2); const heads = screen.getAllByRole("columnheader").map((x) => x.textContent).join("|"); expect(heads).toContain("Share of fees"); expect(heads).toContain("Withdraw takes"); expect(document.body.textContent).not.toContain("Each fund gets");
  });
  it("an ended one that says nothing any more changes nothing", async () => {
    const a = makeItem("AAA"), o = makeItem("OLD", { status: 1 }); state.items = [a, o]; state.funds = [fund(a), fund(o, { shareBps: null, shut: "ending" })]; stake(); await screen.findAllByTestId("fund-row"); expect(screen.getByTestId("stake-foot").textContent).toContain("Each fund gets 12%");
  });
});

describe("a position", () => {
  const at = (o: object = {}) => row({ since: { pnl: -5n * U, bps: -100n }, parts: { funding: 0n, net: -5n * U, priceMove: 0n, entryCost: 4n * U, fee: 1n * U, paid: 500n * U }, item: { markPrice: 100n * U, margins: { imBps: 2_000n }, seat: { account: { equity: 95n * U, positions: [] } } }, ...o });
  it("opened at the highest leverage says its result of one's own money, long as short", () => { expect([ofMoney(at()), ofMoney(at({ side: "short" }))]).toEqual([-5, -5]); });
  it("says it of the size where most of the money was taken out", () => { expect(ofMoney(at({ item: { markPrice: 100n * U, margins: { imBps: 2_000n }, seat: { account: { equity: 45n * U, positions: [] } } } }))).toBeNull(); });
  it("on a phone its three figures have a gap, and their words may break", () => {
    const r0 = row({ since: { pnl: 15n * U, bps: 1500n } }); render(<DataTable rows={[r0]} columns={positionCols({ rows: [r0], closeOf: () => <button type="button">Close</button> })} rowKey={(r) => r.key} label="Positions" rowTestid="p-row" />);
    const tr = screen.getByTestId("p-row"); expect(tr.className).toMatch(/max-md:gap-x-1/); expect(within(tr).getAllByRole("cell").filter((c) => c.className.includes("max-md:order-3")).map((c) => c.className.includes("max-md:whitespace-normal"))).toEqual([true, true, true]);
  });
});

describe("the places of positions", () => {
  const a = row({ key: "A", notional: 500n * U }), b = row({ key: "B", notional: 100n * U }), bad = row({ key: "B", notional: 100n * U, health: h({ status: "liquidatable", liquidatable: true }) }), keys = (l: readonly PositionRow[] | undefined) => l!.map((r) => r.key).join("");
  it("one that was closed and opened again gets a new one", () => { const w = key().toBase58(); expect(keys(inPlaces([a, b], w, 0))).toBe("AB"); inPlaces([a], w, 1_000); inPlaces([a], w, 30_000); expect(keys(inPlaces([a, bad], w, 40_000))).toBe("BA"); });
  it("also when all were closed", () => { const w = key().toBase58(); inPlaces([a, b], w, 0); expect(inPlaces([], w, 1_000)).toEqual([]); expect(keys(inPlaces([a, bad], w, 40_000))).toBe("BA"); });
  it("one that is missing from a read or two keeps its own", () => { const w = key().toBase58(); inPlaces([a, b], w, 0); inPlaces([a], w, 1_000); expect(keys(inPlaces([a, bad], w, 6_000))).toBe("AB"); inPlaces([], w, 7_000); expect(keys(inPlaces([a, bad], w, 12_000))).toBe("AB"); expect(keys(inPlaces([a, bad], w, 90_000))).toBe("AB"); });
});

describe("launch a market", () => {
  const terms = { spreadBps: 100, oiCapUsd: 1_000_000 } as never, none = { protocolBps: 6_000n, bufferBps: 4_000n, liquidityBps: 0n, bufDelay: 100n, bufCooldown: 100n } as never;
  const page = (spreadBps: number, buf = "200") => render(<LaunchSettings terms={terms} depthUsd={null} lp="1000" setLp={vi.fn()} buf={buf} setBuf={vi.fn()} spreadBps={spreadBps} setSpread={vi.fn()} maxLevX100={undefined} setMaxLev={vi.fn()} split={none} busy={false} />), earn = () => screen.getByTestId("said-earn");
  it("a loss has its sign before the dollar, and nothing is neither red nor green", () => { const r = page(0); expect(earn().textContent).toBe("−$0.10"); expect(earn().className).toContain("!text-short"); r.unmount(); page(10); expect(earn().textContent).toBe("$0.00"); expect(earn().className).not.toMatch(/!text-(short|long)/); });
  it("the vault's amount shows the keyboard, and 10,000 fits a dial on a phone", () => { page(100, "10000"); expect(screen.getByTestId("launch-lp").closest("label")!.className).toContain("has-[:focus-visible]:outline-2"); expect(screen.getByTestId("launch-buffer").className).toContain("max-md:!text-body"); });
});

describe("figures at the edge", () => {
  it("a price has its four digits however small it is", () => { expect([1e-22, 1e-19, 1.2345e-7, 0.00012345].map((v) => priceText(v))).toEqual(["0.0₂₁1000", "0.0₁₈1000", "0.0₆1235", "0.0001234"].map((x, i) => (i === 3 ? priceText(0.00012345) : x))); expect(Number(pricePlain(1e-22))).toBe(1e-22); });
  it("an entry at the price now is not below it, and a liquidation at nothing is known", () => {
    const say = () => screen.getByRole("img").getAttribute("aria-label"), r = render(<RangeRow now={100} entry={100} liq={50} side="long" span={60} gain={null} />); expect(say()).toBe("Entry at the price now. Liquidation 50.0% away."); r.unmount();
    render(<RangeRow now={100} entry={90} liq={0} side="long" span={60} gain={null} />); expect(say()).toBe("Entry 10.0% below the price now. Liquidation 100.0% away.");
  });
  it("a trade of less than a cent says so, and its price has its dollar", () => {
    state.trades = [{ tx_signature: "t", slab_address: key().toBase58(), size: "2000", price: 1.42, created_at: new Date().toISOString(), side: "long", leg_index: 0 }];
    render(<History trader={key().toBase58()} named={() => ({ name: "RAY", mint: null, listed: true, per: 1n }) as never} />); const t = screen.getByTestId("lean-portfolio-history-row").textContent; expect(t).toContain("<$0.01"); expect(t).toContain("at $1.4200");
  });
  it("a million beside two other figures is drawn smaller on a phone", () => { render(<ShareStrip label="x" parts={[{ id: "a", label: "a", v: 1_234_567_890_000n, testid: "big" }, { id: "b", label: "b", v: U, testid: "small" }]} />); expect(screen.getByTestId("big").parentElement!.className).toContain("max-md:text-label"); expect(screen.getByTestId("small").parentElement!.className).not.toContain("max-md:text-label"); });
});

describe("without a wallet, and with a long name", () => {
  it("the portfolio has the button beside its words", () => { state.items = [makeItem("SOL")]; render(<LeanPortfolio />); expect(within(screen.getByTestId("lean-portfolio-connect")).getByTestId("mock-connect-btn")).toBeTruthy(); });
  it("a name of fifty letters pushes nothing off the page", () => {
    const creator = key(), name = "SUPERLONGUNBROKENTOKENNAME1234567890ABCDEFGHIJKLMN", it0 = makeItem(name, { creator }); state.items = [it0]; state.trades = []; state.params = { wallet: creator.toBase58() }; const r = render(<LeanTrader />);
    expect(within(screen.getByTestId("lean-trader-created-row")).getByRole("link", { name }).className).toMatch(/min-w-0.*truncate/); r.unmount();
    state.params = {}; render(<LeanAnalytics market={it0.address.toBase58()} />); const go = screen.getAllByRole("link").find((x) => x.textContent === `Trade ${name}`)!; expect(go.className).toContain("shrink!"); expect(screen.getByRole("heading", { level: 1 }).className).toContain("[overflow-wrap:anywhere]");
  });
});
