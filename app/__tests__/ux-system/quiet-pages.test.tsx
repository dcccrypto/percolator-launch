// @vitest-environment happy-dom
/** The quiet pages (part 6): analytics says what the chain knows, and says once that there is no trade history; no column and no figure stands there only to be a dash. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const m = vi.hoisted(() => ({ partial: false, items: [] as unknown[], trades: null as unknown[] | null, error: null as string | null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/analytics" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }) }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({
  useIndexerTrades: () => ({ rows: m.trades ?? undefined, error: m.error, enabled: m.trades !== null || !!m.error }), useIndexerEvents: () => ({ rows: m.trades ? [] : undefined, error: m.error, enabled: m.trades !== null || !!m.error }),
}));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, ctx: null, caps: { tokenMarkets: true } } }),
  useLeanMarkets: () => ({ items: m.items, busy: null, loaded: true, addonsError: null, error: null }), useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6 }), useLeanAppFaucet: () => ({}),
}));
vi.mock("@/lib/engine/addons/views/read", async (o) => { const real = await o<typeof import("@/lib/engine/addons/views/read")>(); return { ...real, listPartial: (x: never) => m.partial || real.listPartial(x) }; });
import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";
import { SidesBar } from "@/components/lean/scale";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey;
const item = (label: string, o: object = {}, long = 30n * U, short = 10n * U) => ({ address: key(), label, asset: label, mint: key().toBase58(), markPrice: 2n * U, unitExp: -6, limitsInput: { ...fixtureLimits, market: { ...fixtureLimits.market, oiLong: long, oiShort: long } }, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U, usersLong: long, usersShort: short, maxLevX100: 500n },
  margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: key(), creator: key(), position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const text = (id: string) => screen.getByTestId(id).textContent!, heads = () => screen.getAllByRole("columnheader").map((x) => x.textContent!.replace(/[^\w ]/g, "").trim());
const width = (el: Element) => (el as HTMLElement).style.flex;
afterEach(() => { cleanup(); m.items = []; m.trades = null; m.error = null; m.partial = false; });

describe("analytics of all markets", () => {
  it("a list that could not be read at all is a dash, not $0 (money review S1)", () => {
    m.items = []; m.partial = true; render(<LeanAnalytics />); expect(text("lean-analytics-total-oi")).toBe("–"); expect(screen.getByTestId("lean-analytics-unread")).toBeTruthy();
  });
  it("without a trade history: what the chain knows, one sentence, and no volume, trades or liquidations as dashes", () => {
    m.items = [item("AAA"), item("BBB")]; render(<LeanAnalytics />);
    expect(text("lean-analytics-total-oi")).toBe("$120"); expect(screen.getAllByTestId("lean-analytics-no-history")).toHaveLength(1); expect(document.body.textContent!.match(/trade history/g)).toHaveLength(1);
    expect(heads()).toEqual(["Market", "Price", "Open interest", "Long and short", "Funding 1h"]); expect(document.body.textContent).not.toMatch(/Setting up|Ended|Volume 24h/);
    expect(screen.getAllByTestId("lean-analytics-row")[0]!.textContent).toContain("2.0000"); expect(screen.getAllByTestId("lean-analytics-row")[0]!.textContent).not.toContain("$2.0");
  });
  it("with one: volume and trades of the day, in the head and in each row", () => {
    m.items = [item("AAA"), item("BBB")]; const a = (m.items[0] as MarketItem).address.toBase58(), at = new Date().toISOString();
    m.trades = [{ tx_signature: "1", slab_address: a, size: "5000000", price: 2, created_at: at, side: "long", leg_index: 0 }, { tx_signature: "2", slab_address: a, size: "-5000000", price: 2, created_at: "2020-01-01T00:00:00Z", side: "short", leg_index: 0 }]; render(<LeanAnalytics />);
    expect(text("lean-analytics-total-volume")).toBe("$10"); expect(text("lean-analytics-total-trades")).toBe("1"); expect(heads()).toContain("Volume 24h"); expect(screen.queryByTestId("lean-analytics-no-history")).toBeNull();
    const rows = Object.fromEntries(screen.getAllByTestId("lean-analytics-row").map((r) => [r.getAttribute("data-market"), r.textContent])); expect(rows[a]).toMatch(/\$101$/); expect(rows[(m.items[1] as MarketItem).address.toBase58()]).toMatch(/\$00$/);
  });
  it("a history that cannot be read is a dash, never a zero", () => {
    m.items = [item("AAA")]; m.error = "Trade history is not reachable right now."; render(<LeanAnalytics />); expect(text("lean-analytics-total-volume")).toBe("–"); expect(text("lean-analytics-total-trades")).toBe("–"); expect(text("lean-analytics-trades-error")).toContain("not reachable"); expect(text("lean-analytics-row")).toMatch(/––$/);
  });
  it("a market without a price has no open interest and takes the bar of all of them away", () => {
    m.items = [item("AAA"), item("BBB")]; const v = render(<LeanAnalytics />); expect(screen.getByTestId("lean-analytics-sides")).toBeTruthy(); v.unmount();
    m.items = [item("AAA"), item("BBB", { markPrice: 0n })]; const w = render(<LeanAnalytics />); expect(screen.queryByTestId("lean-analytics-sides")).toBeNull(); expect(text("lean-analytics-total-oi")).toBe("$60"); expect(text("lean-analytics-totals")).toContain("in 1 of 2 markets");
    const none = screen.getAllByTestId("lean-analytics-row").find((r) => r.textContent!.includes("BBB"))!; expect(none.textContent).not.toContain("$0"); expect(within(none).queryByRole("img", { name: /held|Long/ })).toBeNull(); w.unmount();
    m.items = [item("BBB", { markPrice: 0n })]; render(<LeanAnalytics />); expect(text("lean-analytics-total-oi")).toBe("–"); // none known is no $0
  });
});
describe("analytics of one market", () => {
  it("the price without $, both sides in money and in the token, and the history said once", () => {
    const x = item("PENGU"); m.items = [x]; render(<LeanAnalytics market={x.address.toBase58()} />);
    expect(text("lean-analytics-mark")).toBe("2.0000"); expect(text("lean-analytics-oi-long")).toBe("$60 30 PENGU"); expect(text("lean-analytics-oi-short")).toBe("$20 10 PENGU"); expect(document.body.textContent!.match(/trade history/g)).toHaveLength(1);
    expect(screen.getAllByRole("link", { name: "Trade PENGU" })).toHaveLength(1);
  });
});
describe("a market that is shut (money review H1)", () => {
  it.each([["halted", { halted: true }, /Closes only|Paused/], ["ended", { status: 1 }, /Ended/], ["not open yet", { trading: { stage: "market" } }, /Not trading yet|Setting up|vault/i]])("%s: its page says so beside the price, and has no room in dollars", (_n, o, word) => {
    const x = item("PENGU", o as object); m.items = [x]; render(<LeanAnalytics market={x.address.toBase58()} />); expect(text("market-status")).toMatch(word as RegExp); for (const id of ["lean-analytics-room", "lean-analytics-room-short"]) expect(text(id)).not.toContain("$");
  });
});
describe("longs against shorts", () => {
  it("is true to size; nothing held is empty, not known is a dash", () => {
    render(<SidesBar v={{ long: 30n * U, short: 10n * U }} testid="b" />); const [l, s] = [...screen.getByTestId("b").children]; expect(width(l!)).toMatch(/^7500/); expect(width(s!)).toMatch(/^2500/); expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Long $30, short $10"); cleanup();
    render(<SidesBar v={{ long: 30n * U, short: 10n * U }} of={160n * U} testid="b" />); expect(screen.getByTestId("b").style.width).toContain("25%"); cleanup(); // against the largest of the list
    render(<SidesBar v={{ long: 0n, short: 0n }} testid="b" />); expect(screen.getByTestId("b").children).toHaveLength(0); cleanup(); render(<SidesBar v={null} testid="b" />); expect(document.body.textContent).toBe("–");
  });
});
