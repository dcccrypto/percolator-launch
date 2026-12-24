// @vitest-environment happy-dom
/** what a trader reads: the position row (entry, mark, profit since entry), the phone's position strip, the order's cost, and the market list's sorting */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n, addr = Keypair.generate().publicKey;
const item = (o: Partial<MarketItem> = {}): MarketItem => ({
  address: addr, label: "BTC", asset: "BTC", markPrice: 110n * U, status: 0, riskCfg: PublicKey.default, relayCfg: null, limits: null, position: { side: "long", notional: 220n * U }, nowSlot: 1n,
  funding: { kind: "none", rule: "" }, limitsInput: { ...fixtureLimits, market: { ...fixtureLimits.market, markPrice: 110n * U } }, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
} as MarketItem);
const st = vi.hoisted(() => ({ items: [] as unknown[], fills: undefined as unknown, asked: [] as unknown[], leg: {} as Record<string, unknown>, health: {} as object, me: { wallet: null as unknown }, stats: {} as Record<string, number>, volume: {} as Record<string, number | null> }));
const legOf = (o = {}) => ({ marketId: "BTC", symbol: "BTC", side: "long", size: 2n * U, rawSize: 2n * U, notional: 220n * U, unsettledPnl: 1n * U, bookedPnl: 0n, pnl: 1n * U, maintenanceMargin: 11n * U, marketAddress: addr.toBase58(), ...o });
vi.mock("next/link", () => ({ default: ({ children, ...p }: { children: React.ReactNode; href: string }) => <a {...p}>{children}</a> }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: (f: unknown) => { st.asked.push(f); return { rows: st.fills, error: null, enabled: true }; } }));
vi.mock("swr", () => ({ default: (k: string | null) => ({ data: k?.endsWith("/health") ? st.health : undefined }) }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://idx.test" }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ forMarket: (it: MarketItem) => (it.label in st.stats ? { change24h: st.stats[it.label] } : null), volumeOf: (it: MarketItem) => st.volume[it.label] ?? null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null }), useLeanAppFaucet: () => ({ enabled: false }),
  useLeanMarkets: () => ({ items: st.items, busy: null, status: null, actionError: null, closePosition: vi.fn() }),
  useLeanAccount: () => ({ wallet: st.me.wallet, account: { equity: 500n * U, capital: 480n * U, positions: st.leg.size ? [st.leg] : [] }, actions: { busy: null }, quoteDecimals: 6 }),
}));
import { PositionsTable, MarketRow } from "@/components/lean/app/shared";
import { PositionStrip } from "@/components/lean/app/trade/PositionStrip";
import { AfterOrderLines } from "@/components/lean/app/trade/AfterOrderLines";
import { AccountStats } from "@/components/lean/app/pages/LeanPortfolioParts";
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";

const fill = (price: number, size = 2) => ({ slab_address: addr.toBase58(), side: "long", size: String(size * 1e6), price, leg_index: 0, kind: "trade", is_liquidation: false });
const text = (id: string) => screen.getByTestId(id).textContent;
const OK = { status: "ok", behind: false, skippedSignatures: 0, lastPassAgeSec: 5 };
/** a new wallet each time: the gate remembers what a wallet held */
const setup = (o: { fills?: { trader?: string }[]; leg?: object } = {}) => { const w = Keypair.generate().publicKey; st.me.wallet = w; st.health = OK; o.fills = o.fills?.map((f) => ({ trader: w.toBase58(), ...f })); st.items = [item()]; st.leg = legOf(o.leg); st.fills = o.fills; };
afterEach(() => { cleanup(); st.stats = {}; st.volume = {}; st.asked = []; });

describe("position row", () => {
  it("entry, mark and profit since entry, not the part the chain has not settled yet", () => {
    setup({ fills: [fill(100)] }); render(<><PositionsTable /><AccountStats /></>);
    expect(text("lean-position-entry")).toBe("$100.00from trades"); expect(text("lean-position-mark")).toBe("$110.00");
    expect(text("lean-position-pnl")).toBe("$20.00+10.00%");
    expect(text("lean-summary-pnl")).toBe("$20.00"); expect(screen.getByText("Unrealised PnL")).toBeTruthy();
  });
  it("fills that do not add up: no entry, and the chain's figure under its own name", () => {
    setup({ fills: [fill(100, 1)] }); render(<><PositionsTable /><AccountStats /></>);
    expect(text("lean-position-entry")).toBe("–"); expect(text("lean-position-pnl")).toBe("$1.00unsettled");
    expect(text("lean-summary-pnl")).toBe("$1.00"); expect(screen.getByText("Unsettled PnL")).toBeTruthy();
  });
  it("a loss below a cent is zero, never -$0.00", () => {
    setup({ fills: undefined, leg: { pnl: -3_000n } }); render(<PositionsTable />);
    expect(text("lean-position-pnl")).toBe("$0.00unsettled");
  });
  it("another wallet's cached fills, or an indexer that is behind: no entry", () => {
    setup({ fills: [{ ...fill(100), trader: Keypair.generate().publicKey.toBase58() }] }); render(<PositionsTable />); expect(text("lean-position-entry")).toBe("–"); cleanup();
    setup({ fills: [fill(100)] }); st.health = { ...OK, behind: true }; render(<PositionsTable />); expect(text("lean-position-entry")).toBe("–");
  });
  it("without a position nobody asks for the fills", () => {
    setup(); st.items = [item({ position: null })]; st.leg = {}; render(<PositionsTable />);
    expect(st.asked.length).toBeGreaterThan(0); expect(st.asked.every((f) => (f as { trader: unknown }).trader === null)).toBe(true);
  });
});

describe("phone position strip", () => {
  it("side, size and profit; a press opens the Positions tab and goes to it", () => {
    setup({ fills: [fill(100)] }); const go = vi.fn(), tab = vi.fn(); Element.prototype.scrollIntoView = go;
    render(<><button id="lean-tab-positions" onClick={tab} /><div id="lean-dock" /><PositionStrip market={addr.toBase58()} /></>);
    const s = screen.getByTestId("lean-position-strip"); expect(s.textContent).toBe("long2 BTC$20.00›"); expect(s.getAttribute("aria-label")).toBe("Your position: long 2 BTC, $20.00 since entry. Show it");
    fireEvent.click(s); expect(tab).toHaveBeenCalledOnce(); expect(go).toHaveBeenCalledOnce();
  });
  it("nothing for another market", () => { setup(); render(<PositionStrip market={PublicKey.default.toBase58()} />); expect(screen.queryByTestId("lean-position-strip")).toBeNull(); });
});

describe("order lines", () => {
  const flat = item({ position: null, limitsInput: { ...fixtureLimits, taker: undefined } });
  it("cost and liquidation price; only the cost without an account or with a position elsewhere; nothing without a quote", () => {
    const acct = (positions: unknown[]) => ({ equity: 100n * U, positions }) as never;
    const { rerender } = render(<AfterOrderLines it={flat} account={acct([])} buys qty={2n * U} px={111n * U} />);
    expect(text("lean-after-cost")).toContain("≈ $2.22"); expect(text("lean-after-liq")).toMatch(/\$\d+\.\d\d/);
    for (const a of [null, acct([{ marketAddress: "elsewhere" }])]) { rerender(<AfterOrderLines it={flat} account={a} buys qty={2n * U} px={111n * U} />); expect(screen.queryByTestId("lean-after-liq")).toBeNull(); expect(screen.getByTestId("lean-after-cost")).toBeTruthy(); }
    rerender(<AfterOrderLines it={item({ limitsInput: { ...fixtureLimits, taker: { signed: 5n * U, recSigned: 5n * U } } })} account={acct([])} buys={false} qty={2n * U} px={109n * U} />); expect(screen.queryByTestId("lean-after-cost")).toBeNull(); // only reduces
    rerender(<AfterOrderLines it={flat} account={acct([])} buys qty={2n * U} px={undefined} />); expect(screen.queryByTestId("lean-after-cost")).toBeNull();
  });
});

describe("market list", () => {
  const three = () => { st.items = [["BTC", 3n], ["SOL", 1n], ["ETH", 2n]].map(([label, p]) => item({ label: label as string, asset: label as string, address: Keypair.generate().publicKey, position: null, markPrice: (p as bigint) * U, official: label === "BTC" })); st.stats = { BTC: 1, ETH: 5 }; st.volume = { BTC: 10, SOL: 30, ETH: 20 }; };
  const order = () => screen.getAllByTestId("lean-market-row").map((r) => r.textContent!.slice(0, 3));
  it("a header sorts high to low, then low to high, then gives the first order back; unknown figures stay last; it says so to a screen reader", () => {
    three(); render(<LeanMarkets />); const first = order(), vol = screen.getByTestId("lean-sort-volume");
    expect(vol.getAttribute("aria-pressed")).toBe("false"); expect(screen.getByTestId("lean-markets-users")).toBeTruthy();
    fireEvent.click(vol); expect(order()).toEqual(["SOL", "ETH", "BTC"]); expect(vol.getAttribute("aria-label")).toContain("now high to low"); expect(screen.queryByTestId("lean-markets-users")).toBeNull();
    fireEvent.click(vol); expect(order()).toEqual(["BTC", "ETH", "SOL"]);
    fireEvent.click(vol); expect(order()).toEqual(first);
    const day = screen.getByTestId("lean-sort-change"); fireEvent.click(day); expect(order()).toEqual(["ETH", "BTC", "SOL"]); fireEvent.click(day); expect(order()).toEqual(["BTC", "ETH", "SOL"]);
  });
  it("home and phone rows show the day; a market that only closes shows that instead", () => {
    st.stats = { BTC: 1.5 }; st.volume = { BTC: 1234 };
    const { rerender } = render(<MarketRow it={item({ position: null })} name="BTC" compact />);
    expect(text("lean-row-day")).toBe("+1.50%$1,234"); expect(screen.queryByTestId("market-status")).toBeNull();
    rerender(<MarketRow it={item({ position: null, halted: true })} name="BTC" compact />);
    expect(within(screen.getByTestId("lean-market-row")).getByTestId("market-status")).toBeTruthy(); expect(screen.queryByTestId("lean-row-day")).toBeNull();
  });
});
