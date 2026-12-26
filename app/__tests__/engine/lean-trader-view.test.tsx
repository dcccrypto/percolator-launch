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
const st = vi.hoisted(() => ({ items: [] as unknown[], entry: null as bigint | null, leg: {} as Record<string, unknown>, me: { wallet: null as unknown }, stats: {} as Record<string, number>, volume: {} as Record<string, number | null> }));
const legOf = (o = {}) => ({ marketId: "BTC", symbol: "BTC", side: "long", size: 2n * U, rawSize: 2n * U, notional: 220n * U, unsettledPnl: 1n * U, bookedPnl: 0n, pnl: 1n * U, maintenanceMargin: 11n * U, marketAddress: addr.toBase58(), ...o });
vi.mock("next/navigation", () => ({ useRouter: () => ({ prefetch: () => {}, push: () => {} }), useParams: () => ({}), usePathname: () => "/markets" }));
vi.mock("next/link", () => ({ default: ({ children, ...p }: { children: React.ReactNode; href: string }) => <a {...p}>{children}</a> }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => st.entry }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ markUsd: (it: { markPrice: bigint }) => Number(it.markPrice) / 1e6, useIndexStats: () => ({ forMarket: (it: MarketItem) => (it.label in st.stats ? { change24h: st.stats[it.label] } : null), volumeOf: (it: MarketItem) => st.volume[it.label] ?? null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null, addons: {} }), useLeanAppFaucet: () => ({ enabled: false }),
  useLeanMarkets: () => ({ items: st.items, busy: null, status: null, actionError: null, closePosition: vi.fn() }),
  useLeanAccount: () => ({ wallet: st.me.wallet, account: { equity: 500n * U, capital: 480n * U, positions: st.leg.size ? [st.leg] : [] }, actions: { busy: null }, quoteDecimals: 6 }),
}));
import { PositionsTable, MarketRow, usePositions } from "@/components/lean/app/shared";
import { Card } from "@/components/lean/app/terminal/Phone";
import { AfterOrderLines } from "@/components/lean/app/trade/AfterOrderLines";
import { AccountStats } from "@/components/lean/app/pages/LeanPortfolioParts";
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";

const text = (id: string) => screen.getByTestId(id).textContent;
const setup = (o: { entry?: number; leg?: object } = {}) => { st.me.wallet = Keypair.generate().publicKey; st.items = [item()]; st.leg = legOf(o.leg); st.entry = o.entry ? BigInt(o.entry) * U : null; };
afterEach(() => { cleanup(); st.stats = {}; st.volume = {}; });

describe("position row", () => {
  it("entry, mark and profit since entry, not the part the chain has not settled yet", () => {
    setup({ entry: 100 }); render(<><PositionsTable /><AccountStats /></>);
    expect(text("lean-position-entry")).toBe("$100.00from trades"); expect(text("lean-position-mark")).toBe("$110.00");
    expect(text("lean-position-pnl")).toBe("$20.00+10.00%");
    expect(text("lean-summary-pnl")).toBe("$20.00"); expect(screen.getByText("Unrealised PnL")).toBeTruthy();
  });
  it("no proven entry: a dash, and the chain's figure under its own name", () => {
    setup(); render(<><PositionsTable /><AccountStats /></>);
    expect(text("lean-position-entry")).toBe("–"); expect(text("lean-position-pnl")).toBe("$1.00unsettled");
    expect(text("lean-summary-pnl")).toBe("$1.00"); expect(screen.getByText("Unsettled PnL")).toBeTruthy();
  });
  it("a loss below a cent is zero, never -$0.00", () => {
    setup({ leg: { pnl: -3_000n } }); render(<PositionsTable />);
    expect(text("lean-position-pnl")).toBe("$0.00unsettled");
  });
});

describe("phone position card", () => {
  const Cards = ({ asked, onClose }: { asked: boolean; onClose: () => void }) => <>{usePositions().rows?.map((r) => <Card key={r.key} r={r} asked={asked} onClose={onClose} />)}</>;
  it("side, size and profit; Close opens the close", () => {
    setup({ entry: 100 }); const onClose = vi.fn(); render(<Cards asked={false} onClose={onClose} />);
    const s = screen.getByTestId("lean-position-strip"); expect(s.getAttribute("data-side")).toBe("long"); expect(s.textContent).toContain("long"); expect(s.textContent).toMatch(/\$20\.00/);
    expect(text("lean-phone-close")).toBe("Close"); fireEvent.click(screen.getByTestId("lean-phone-close")); expect(onClose).toHaveBeenCalledOnce();
  });
  it("a close that is asked for and not filled yet is said on the card", () => { setup({ entry: 100 }); render(<Cards asked onClose={() => {}} />); expect(text("lean-phone-close")).toBe("Closing…"); });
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
    const dir = () => vol.closest("th")!.getAttribute("aria-sort");
    expect(dir()).toBe("none"); expect(screen.getByTestId("lean-markets-users")).toBeTruthy();
    fireEvent.click(vol); expect(order()).toEqual(["SOL", "ETH", "BTC"]); expect(dir()).toBe("descending"); expect(screen.queryByTestId("lean-markets-users")).toBeNull();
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
