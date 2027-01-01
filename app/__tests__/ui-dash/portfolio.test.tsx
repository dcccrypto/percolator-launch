// @vitest-environment happy-dom
/** The portfolio on one page: full, empty, reads refused, a market that is not listed any more, twelve positions, long names, and the older addresses. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key();
const h = vi.hoisted(() => ({
  items: [] as unknown[] | undefined, balance: 0n as bigint | null, balanceError: null as string | null, left: [] as unknown[], leftUnread: 0, leftHangs: false, live: null as unknown, wallet: null as unknown, earnings: null as null | ((records: unknown[]) => Promise<Map<string, unknown>>), onPlan: null as null | (() => void), addonsError: null as string | null, sol: null as null | ((w: string) => Promise<number>), desk: null as unknown, entry: null as bigint | null, buffers: [] as unknown[], trades: [] as unknown[] | undefined, tradesError: null as string | null,
  names: new Map<string, { name: string; mint: string | null }>(), noNames: false, replaced: [] as string[], desks: [] as string[], faucet: true, itemsError: null as string | null,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: () => {}, replace: (x: string) => { h.replaced.push(x); } }), usePathname: () => "/portfolio", useParams: () => ({}) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.buffers, readLeft: async () => (h.leftHangs ? new Promise(() => {}) : { left: h.left, unread: h.leftUnread }) }));
vi.mock("@/lib/engine/addons/views/market-names", async (orig) => ({ ...(await orig<object>()), namesOf: async () => { if (h.noNames) throw new Error("429"); return h.names; } }));
vi.mock("@/hooks/lean/addons/useSeat", () => ({ useSeat: (_c: unknown, it: { address: PublicKey }) => { h.desks.push(it.address.toBase58()); return h.desk ?? { view: { account: { positions: [{}] } }, status: null }; } }));
vi.mock("@/components/lean/addons/SeatTicket", () => ({ SeatTicket: () => null, SeatClose: ({ it }: { it: { unitExp?: number | null } }) => <div data-testid="seat-close-stub" data-unit={String(it.unitExp)} />, SeatMoney: () => <div data-testid="seat-money-stub" />, SeatStatusLine: ({ d }: { d: { status: { text: string } | null } }) => (d.status ? <p data-testid="seat-status-stub">{d.status.text}</p> : null) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/lib/engine/addons/seat/entry", async (o) => ({ ...(await o<object>()), seatEntry: () => h.entry }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerTrades: () => ({ rows: h.trades, error: h.tradesError, enabled: true }), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/useIndexStats", async (o) => ({ ...(await o<object>()), useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (o) => ({ ...(await o<object>()), useLivePrices: () => () => h.live, useLivePrice: (it: { markPrice: bigint }) => ({ px: it.markPrice, state: "none" }), sinceRead: () => 0n }));
const ctx = { conn: { getSlot: async () => 0, getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => null) }, dep: { risk: { program: PublicKey.default }, feedRelay: PublicKey.default }, lean: { deployment: { dex: key(), programs: {} } } };
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: { seatsOnly: true }, info: { quoteDecimals: 6, quoteMint: PublicKey.default }, error: null, connection: { getBalance: async (w: { toBase58(): string }) => (h.sol ? h.sol(w.toBase58()) : 0) }, addons: { loaded: true, caps: { tokenMarkets: true }, ctx, error: null } }),
  useLeanAccount: () => ({ wallet: h.wallet ?? me, account: null, tokenBalance: h.balance, error: h.balanceError, quoteDecimals: 6, actions: { busy: null, status: null, error: null }, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: h.items, error: h.itemsError, addonsError: h.addonsError, busy: null, status: null, actionError: null, refresh: async () => {}, lpResults: [], pressCount: 0 }),
  useLeanAppFaucet: () => ({ enabled: h.faucet, checked: true, busy: false, msg: null, claim: async () => {} }),
}));

vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async (_c: unknown, records: unknown[]) => (h.earnings ? h.earnings(records) : new Map()) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async () => { h.onPlan?.(); return { plan: {}, signature: "s" }; } }));

import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import LeanWallet from "@/components/lean/app/pages/LeanWallet";
import LeanToMyMarkets from "@/components/lean/app/pages/LeanToMyMarkets";
import { addUp, atLeast } from "@/hooks/lean/addons/usePortfolio";
import { STATUS } from "@percolator/lean";
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { flagWords } from "@/lib/feeds/client";
import { nameOfRelay } from "@/lib/engine/addons/views/market-names";

/** a market with the wallet's own money in it: `long`: a position of $200 at $100 */
const market = (name: string | null, o: { long?: boolean; equity?: bigint; mine?: boolean; more?: object } = {}) => {
  const address = key(), k = address.toBase58();
  return {
    address, label: name ?? `Market ${k.slice(0, 4)}…${k.slice(-4)}`, asset: name, mint: name ? key().toBase58() : undefined, markPrice: 100n * U, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput: null, riskCfg: key(), nowSlot: 1_000n, bySeat: true, status: 0,
    creator: o.mine ? me : key(), record: null, trading: { stage: "ready", lpEquity: 1_000n * U, lpAuth: o.mine ? me : key() }, lpAuth: o.mine ? me : key(),
    position: o.long ? { side: "long", notional: 200n * U } : null,
    seat: o.long || o.equity ? { address: key(), seat: { seq: 1n, asked: false, forced: false, keys: [], portfolio: key() }, account: { address: key(), owner: me, equity: o.equity ?? 100n * U, capital: o.long ? 60n * U : o.equity ?? 0n, lockedMargin: 40n * U, totalMaintenanceMargin: 20n * U, totalInitialMargin: 40n * U, bookedFlat: 0n,
      positions: o.long ? [{ marketId: name, symbol: name, side: "long", size: 2n * U, rawSize: 2n * U, closeSize: 2n * U, notional: 200n * U, unsettledPnl: 5n * U, bookedPnl: 0n, pnl: 5n * U, maintenanceMargin: 20n * U, marketAddress: k }] : [] } } : null,
    ...o.more,
  };
};
const old = (at: PublicKey) => ({ address: key(), rcfg: key(), pool: { market: at, cfg: key(), dex: key() }, worth: 90n * U, position: { side: "long", notional: 70n * U, closeSize: U }, steps: ["close", "part"], wait: null, held: U, slot: 1n });
const show = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanPortfolio /></SWRConfig>);
const text = (id: string) => screen.getByTestId(id).textContent, said = () => document.body.textContent!;

beforeEach(() => { Object.assign(h, { items: [], balance: 1_000n * U, balanceError: null, left: [], leftUnread: 0, leftHangs: false, live: null, wallet: null, earnings: null, onPlan: null, addonsError: null, sol: null, desk: null, entry: null, buffers: [], trades: [], tradesError: null, names: new Map(), noNames: false, replaced: [], desks: [], faucet: true, itemsError: null }); window.history.replaceState(null, "", "/portfolio"); });
afterEach(cleanup);

describe("the portfolio", () => {
  it("full: one sum of all parts, each position with name, side, size, money, profit, health and its close button, my market, history; no tabs", async () => {
    const ray = market("RAY", { long: true }), wif = market("WIF", { mine: true });
    h.items = [ray, wif]; h.trades = [{ slab_address: ray.address.toBase58(), side: "long", size: "2000000", price: 100, tx_signature: "s", leg_index: 0, created_at: new Date().toISOString(), is_liquidation: false }];
    show();
    // 1,000 in the wallet + 100 in the trade + 1,000 of liquidity
    await waitFor(() => expect(text("portfolio-total")).toBe("$2,100.00"));
    expect([text("portfolio-wallet"), text("lean-summary-equity"), text("portfolio-markets-worth"), text("lean-summary-pnl")]).toEqual(["$1,000.00", "$100.00", "$1,000.00", "+$5.00"]);
    expect(screen.queryByTestId("portfolio-total-part")).toBeNull(); expect(screen.queryByRole("tab")).toBeNull();
    const row = within(screen.getByTestId("lean-position-row"));
    expect(row.getByTestId("lean-position-name").textContent).toBe("RAY"); expect(row.getByText("long")).toBeTruthy(); expect(row.getByTestId("lean-position-size").textContent).toBe("$200.00"); expect(row.getByTestId("lean-position-pnl").textContent).toBe("+$5.00unsettled"); expect(row.getByTestId("lean-position-money").textContent).toBe("$100.00");
    expect(row.getByTestId("lean-position-pnl").querySelector<HTMLElement>(".fig")!.style.color).toBe("var(--long)"); expect(row.getByTestId("lean-position-health").textContent).toBe("needs $20.00"); expect(row.getByTestId("lean-position-liq")).toBeTruthy();
    expect(text(`lean-my-market-liquidity-${wif.address.toBase58()}`)).toBe("$1,000.00"); expect(screen.getAllByTestId("lean-portfolio-history-row")).toHaveLength(1);
  });

  it("history: a forced row is not called bought or sold; a liquidation says which position it was, a market's end only that it was closed", async () => {
    const m = market("RAY", { long: true }), at = m.address.toBase58(); h.items = [m];
    const row = (side: string, o: object) => ({ slab_address: at, side, size: "1000000", price: 1, fee: 0, leg_index: 0, tx_signature: `s${side}${JSON.stringify(o)}`, created_at: new Date().toISOString(), is_liquidation: false, kind: "trade", ...o });
    // as the indexer writes them: a liquidation carries the position's side, a market's end the side of the closing trade (here of a long)
    h.trades = [row("long", { is_liquidation: true }), row("short", { is_liquidation: true }), row("short", { kind: "wind_down_close", price: null }), row("long", {}), row("short", {})]; show();
    fireEvent.click(await screen.findByTestId("lean-portfolio-history-more")); // four are shown before the rest is asked for
    const said = (await screen.findAllByTestId("lean-portfolio-history-row")).map((r) => r.querySelector('[data-side], [data-testid="history-closed"]')?.textContent);
    expect(said).toEqual(["long", "short", "Closed", "Bought", "Sold"]);
  });

  it("a market with a closing date: each position there says it, before and after; one that has ended says no date", async () => {
    const lock = (now: bigint | null) => ({ lock: { end: 1_800_000_000n, now } }); h.items = [market("RAY", { long: true, more: lock(1_799_000_000n) }), market("WIF", { long: true, more: lock(1_800_000_000n) }), market("BONK", { long: true, more: lock(null) }), market("JUP", { long: true, more: { ...lock(1_799_000_000n), status: 1 } }), market("PYTH", { long: true })]; show();
    await screen.findAllByTestId("lean-position-row"); expect(screen.getAllByTestId("lean-position-closes").map((x) => x.textContent!.replace(/ \d+ \w+$/, "")).sort()).toEqual(["Closed on", "Closes on", "Closing date:"]);
  });
  it("close opens the trade page's own close box for that market only, over the page, and shuts again", async () => {
    const a = market("RAY", { long: true }), b = market("WIF", { long: true }); h.items = [a, b]; show();
    const close = await screen.findAllByTestId("lean-position-close"); expect(h.desks).toEqual([]); expect(close[1]!.getAttribute("aria-label")).toBe("Close WIF");
    fireEvent.click(close[1]!);
    expect(screen.getByTestId("portfolio-desk").getAttribute("data-market")).toBe(b.address.toBase58()); expect(screen.getByTestId("seat-close-stub")).toBeTruthy(); expect(new Set(h.desks)).toEqual(new Set([b.address.toBase58()])); expect(close[1]!.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(screen.getByTestId("portfolio-desk-shut")); expect(screen.queryByTestId("portfolio-desk")).toBeNull();
  });

  it("the keyboard goes as the eye does: History right after the positions where it stands beside them, last on a narrow page", async () => {
    h.items = [market("WIF", { long: true, mine: true })]; h.trades = [{ slab_address: (h.items[0] as { address: PublicKey }).address.toBase58(), side: "long", size: "1000000", price: 1, fee: 0, is_liquidation: false, kind: "trade", tx_signature: "s", leg_index: 0, created_at: new Date().toISOString() }];
    const after = (a: string, b: string) => !!(screen.getByTestId(a).compareDocumentPosition(screen.getByTestId(b)) & Node.DOCUMENT_POSITION_FOLLOWING);
    for (const [wide, first] of [[true, true], [false, false]] as const) {
      vi.stubGlobal("matchMedia", (q: string) => ({ matches: wide, media: q, addEventListener: () => {}, removeEventListener: () => {} }));
      show(); await screen.findByTestId("lean-my-markets-list"); expect(after("lean-positions", "lean-portfolio-history")).toBe(true); expect(after("lean-portfolio-history", "lean-my-markets-list")).toBe(first); cleanup();
    }
    vi.unstubAllGlobals();
  });
  it.each([["read before", { unitExp: -12, readAt: 1 }, "2,000,000", "-12"], ["read before, without a name then", { unitExp: -9, readAt: 1, asset: null, label: "Market x" }, "2,000", "-9"], ["never read", null, "2", "-6"]] as const)("a list that lacks the market's price relay guesses how it counts (%s): the open close box counts as the row beside it", async (_, first, size, unit) => {
    const m = market(null, { long: true }), page = () => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanPortfolio /></SWRConfig>; if (first) { h.items = [{ ...m, ...first }]; const f = render(page()); await screen.findByTestId("lean-position-row"); f.unmount(); }
    h.items = [{ ...m, unitExp: -6, unitGuess: true, readAt: 2 }]; render(page()); fireEvent.click(await screen.findByTestId("lean-position-close"));
    expect(screen.getByTestId("lean-position-row").textContent).toContain(size); expect(screen.getByTestId("seat-close-stub").getAttribute("data-unit")).toBe(unit);
  });
  it("shutting the close box gives the keyboard back to the button that opened it", async () => {
    h.items = [market("WIF", { long: true })]; show(); const close = (await screen.findAllByTestId("lean-position-close"))[0]!;
    close.focus(); fireEvent.click(close); const shut = screen.getByTestId("portfolio-desk-shut"); shut.focus(); fireEvent.click(shut);
    expect(screen.queryByTestId("portfolio-desk")).toBeNull(); expect(document.activeElement).toBe(close);
  });
  it("empty: a block without anything takes one line or none, and says the next step", async () => {
    h.balance = 0n; show();
    await waitFor(() => expect(text("portfolio-total")).toBe("$0.00"));
    expect(text("lean-no-positions")).toBe("No open positions.Trade"); expect(text("lean-my-markets-empty")).toMatch(/^You have not launched a market yet\./); expect(screen.getByTestId("portfolio-faucet").getAttribute("href")).toBe("/faucet");
    for (const id of ["lean-positions", "lean-portfolio-history", "buffer-stakes", "closed-seats", "portfolio-split", "lean-my-markets-list"]) expect(screen.queryByTestId(id)).toBeNull();
    // no market trades: "launch the first one" is not said twice
    expect(screen.queryByTestId("lean-home-markets")).toBeNull();
  });

  it("a new wallet sees the markets that trade", async () => {
    h.balance = 0n; h.items = [market("RAY")]; show();
    expect(await screen.findByTestId("lean-home-markets")).toBeTruthy(); expect(screen.getByTestId("lean-no-positions")).toBeTruthy();
  });

  it("reads refused: nothing is said to be zero or none, the sum says it is not whole", async () => {
    h.items = [market("RAY", { more: { walletUnknown: true, seat: undefined } })]; h.leftUnread = 1; h.trades = undefined; h.tradesError = "x"; show();
    await waitFor(() => expect(text("portfolio-total-part")).toMatch(/^At least/));
    expect(text("portfolio-total")).toBe("$1,000.00"); expect(text("lean-summary-equity")).toBe("–"); expect(text("lean-summary-pnl")).toBe("–"); expect(screen.getByTestId("lean-positions-unread")).toBeTruthy(); expect(screen.queryByTestId("lean-no-positions")).toBeNull();
    expect(screen.getByTestId("closed-seats-unread")).toBeTruthy(); expect(screen.getByTestId("lean-portfolio-history-unread")).toBeTruthy(); expect(screen.queryByTestId("lean-home-markets")).toBeNull();
    cleanup(); h.balance = null; h.balanceError = "429"; show(); await waitFor(() => expect(text("portfolio-wallet")).toBe("–")); expect(screen.queryByTestId("portfolio-faucet")).toBeNull();
  });
  it("pack C 8: money of markets outside the list that was not all read is not a sum, even when the rest was", async () => {
    h.items = [market("RAY")]; h.leftUnread = 1; show();
    await waitFor(() => expect(text("portfolio-total-part")).toMatch(/^At least/)); expect(text("lean-summary-equity")).toBe("–");
  });
  it("still loading: grey bars, no figure and no \"none\"", () => {
    h.items = undefined; h.balance = null; h.trades = undefined; show();
    for (const id of ["portfolio-total", "portfolio-wallet", "lean-summary-equity", "portfolio-markets-worth"]) expect(screen.getByTestId(id).getAttribute("aria-label")).toBe("Loading");
    expect(said()).not.toMatch(/\$0|No open|not launched/); expect(screen.getByTestId("portfolio-positions-loading")).toBeTruthy();
  });

  it("a market that is not listed any more has its name, its place in the sum and its buttons; its address is one press away", async () => {
    const at = key(), k = at.toBase58(); h.left = [old(at)]; h.names = new Map([[k, { name: "Fartcoin", mint: null }]]); show();
    await waitFor(() => expect(text("closed-name")).toBe("Fartcoin"));
    expect(said()).not.toContain(`Market ${k.slice(0, 4)}`); expect(screen.getByTestId("closed-address").getAttribute("title")).toBe(k); expect(text("lean-summary-equity")).toBe("$90.00"); expect(screen.getByTestId("closed-seat-close")).toBeTruthy(); expect(screen.queryByTestId("lean-no-positions")).toBeNull();
  });
  it("a name that nobody knows is said in plain words, listed or not", async () => {
    h.names = new Map(); const at = key(), it = market(null, { long: true, more: { unlisted: true } }); h.left = [old(at)]; h.items = [it]; show();
    await waitFor(() => expect(text("closed-name")).toBe("Older market")); expect(text("lean-position-name")).toBe("Unnamed market"); expect(said()).not.toContain(it.label);
  });
  it("a name that could not be read is still on its way: neither 'Older' nor 'Unnamed', and never the address", async () => {
    h.noNames = true; const at = key(), it = market(null, { long: true, more: { unlisted: true } }); h.left = [old(at)]; h.items = [it]; show(); await waitFor(() => expect(text("closed-name")).toBe("Loading…")); await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(text("closed-name")).toBe("Loading…"); expect(text("lean-position-name")).toBe("Loading…"); expect(said()).not.toContain(it.label); expect(said()).not.toMatch(/Older market|Unnamed/);
  });

  it("the market list and the wallet page say the same name and the same sum as the portfolio", async () => {
    const at = key(), it = market(null, { long: true, more: { unlisted: true } }); h.left = [old(at)]; h.items = [it]; h.names = new Map([[it.address.toBase58(), { name: "RAY", mint: null }]]);
    const wrap = (x: React.ReactNode) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{x}</SWRConfig>);
    wrap(<LeanMarkets />); await waitFor(() => expect(screen.getByTestId("lean-market-row").textContent).toMatch(/RAY/)); expect(said()).not.toContain(it.label); cleanup();
    wrap(<LeanWallet />); await waitFor(() => expect(text("lean-wallet-in-markets")).toBe("$190.00"));
  });

  it("twelve positions and a very long name: every row is there with its own close button, and the whole name can be read", async () => {
    const long = "SUPERLONGTOKENNAMETHATNEVERENDS"; h.items = [market(long, { long: true }), ...Array.from({ length: 11 }, (_, i) => market(`T${i}`, { long: true }))]; show();
    await waitFor(() => expect(screen.getAllByTestId("lean-position-row")).toHaveLength(12)); expect(screen.getAllByTestId("lean-position-close")).toHaveLength(12);
    const n = screen.getAllByTestId("lean-position-name").find((x) => x.textContent === long)!; expect(n.getAttribute("title")).toBe(long); expect(n.className).toContain("truncate"); expect(text("lean-summary-equity")).toBe("$1,200.00");
  });
  it("money that waits in a market without a position is shown with its way out", async () => {
    h.items = [market("WIF", { equity: 25n * U })]; show();
    await waitFor(() => expect(text("portfolio-idle")).toContain("$25.00")); fireEvent.click(screen.getByTestId("portfolio-idle-withdraw")); expect(screen.getByTestId("portfolio-desk")).toBeTruthy(); expect(screen.queryByTestId("lean-no-positions")).toBeNull();
  });
});

/** draws the same page again with what `h` says now */
const page = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><LeanPortfolio /></SWRConfig>;
let cache = new Map();
beforeEach(() => { cache = new Map(); });

describe("an answer is not lost, and what is not known is not said", () => {
  it("the open close box stays the same box when its position is gone, and when the money is out", async () => {
    const a = market("RAY", { long: true }), b = market("WIF", { long: true }); h.items = [a, b]; const r = render(page());
    fireEvent.click((await screen.findAllByTestId("lean-position-close"))[0]!); const box = screen.getByTestId("portfolio-desk");
    h.items = [{ ...a, position: null, seat: { ...a.seat, account: { ...a.seat!.account, positions: [] } } }, b]; r.rerender(page());
    expect(screen.getByTestId("portfolio-idle")).toBeTruthy(); expect(screen.getByTestId("portfolio-desk")).toBe(box);
    h.items = [{ ...a, position: null, seat: null }, b]; r.rerender(page()); expect(screen.getByTestId("portfolio-desk")).toBe(box);
    h.items = [{ ...a, position: null, seat: null }]; r.rerender(page()); expect(screen.getByTestId("portfolio-desk")).toBe(box);
  });
  it("what a press on the last market off the list answered stays when its row goes", async () => {
    h.left = [{ ...old(key()), position: undefined, steps: ["clear"] }]; h.onPlan = () => { h.left = []; }; render(page());
    fireEvent.click(await screen.findByTestId("closed-seat-clear"));
    await waitFor(() => expect(screen.getByTestId("lean-no-positions")).toBeTruthy()); expect(text("closed-seats-said")).toMatch(/Cleared away/);
  });
  it("no word of \"no open positions\" while the markets off the list are on their way or could not be read", async () => {
    h.leftHangs = true; show(); await waitFor(() => expect(screen.getByTestId("portfolio-left-loading")).toBeTruthy()); expect(screen.queryByTestId("lean-no-positions")).toBeNull(); expect(screen.getByTestId("lean-summary-pnl").getAttribute("aria-label")).toBe("Loading"); cleanup();
    h.leftHangs = false; h.leftUnread = 1; show(); await waitFor(() => expect(screen.getByTestId("closed-seats-unread")).toBeTruthy()); expect(screen.queryByTestId("lean-no-positions")).toBeNull(); expect(text("lean-summary-pnl")).toBe("–");
  });
  it("the result of a position off the list is not known: a dash, or said to be left out", async () => {
    h.left = [old(key())]; show(); await waitFor(() => expect(screen.getByTestId("closed-seat")).toBeTruthy()); expect(text("lean-summary-pnl")).toBe("–"); cleanup();
    h.items = [market("RAY", { long: true })]; show(); await waitFor(() => expect(text("portfolio-pnl-part")).toBe("without older markets")); expect(text("lean-summary-pnl")).toBe("+$5.00");
  });
  it("another wallet: its sum waits for its own fees, and has none of the wallet before it", async () => {
    const other = key(), a = market("RAY", { mine: true, more: { record: key() } }), b = market("WIF", { more: { record: key(), creator: other, lpAuth: other, trading: { stage: "ready", lpEquity: 1_000n * U, lpAuth: other } } }); h.items = [a, b];
    h.earnings = async (rs) => (rs[0] === undefined || String(rs[0]) === String(a.record) ? new Map([[a.address.toBase58(), { record: a.record, market: a.address, creator: me, claimable: 5n * U, claimed: 0n, liquidityWaits: 0n }]]) : new Promise(() => {}));
    const r = render(page()); await waitFor(() => expect(text("portfolio-total")).toBe("$2,005.00"));
    h.wallet = other; r.rerender(page()); await waitFor(() => expect(screen.getByTestId("portfolio-total").getAttribute("aria-label")).toBe("Loading")); await new Promise((x) => setTimeout(x, 30)); expect(screen.getByTestId("portfolio-total").getAttribute("aria-label")).toBe("Loading");
  });
  it("a stopped live price is said in words, and a token's flags stay beside its name", async () => {
    h.live = { state: "stopped", px: 100n * U }; h.items = [market("RAY", { long: true, more: { flags: ["copycat"] } })]; show();
    await waitFor(() => expect(text("lean-position-stopped")).toMatch(/^The live price has stopped\. On chain it is \$100/)); expect(text("lean-position-flags")).toBe(flagWords(["copycat"]).join(", "));
  });
});

describe("what the page says is true (aw4-dashtruth-0126)", () => {
  const limits = (rcLong = 0n) => ({ cfg: { ceilX100: 500n, rcLong, rcShort: 0n, epochSlots: 12n, lastEpoch: 0n, lLaunch: 200n, lev: [300n, 600n, 500n], thr: [1n, 2n, 3n] }, market: { markPrice: 100n * U, imBps: 2_000n, mmBps: 1_000n, status: 0, oiLong: rcLong, oiShort: 0n }, nowSlot: 1_000n });
  const seated = (account: object, o: object = {}, seat: object = {}) => { const m = market("RAY", { long: true, more: { limitsInput: limits(), ...o } }); return { ...m, seat: { ...m.seat!, ...seat, account: { ...m.seat!.account, ...account } } }; };
  const fee = (m: { address: PublicKey; record?: unknown }, claimable: bigint, claimed = 0n) => [m.address.toBase58(), { market: m.address, record: m.record, creator: me, claimable, claimed, liquidityWaits: 0n, shareBps: 5_000n }] as const;

  it("01 what waits is the money of markets without a position, all of a settled gain and of markets off the list; what stands behind a position is not called free, nothing there can send it", async () => {
    const pos = market("X", { long: true }).seat!.account.positions[0]!, none = async (worth: string) => { await waitFor(() => expect(text("lean-summary-equity")).toBe(worth)); expect(screen.queryByTestId("lean-summary-waits")).toBeNull(); expect(said()).not.toMatch(/free to withdraw|not in use/); cleanup(); };
    h.items = [seated({ capital: 90n * U, lockedMargin: 10n * U, equity: 100n * U, positions: [{ ...pos, size: U, notional: 100n * U }] })]; show(); await none("$100.00");
    const at = key(); h.items = [{ ...seated({ capital: 0n, lockedMargin: 0n, equity: 300n * U, positions: [] }, { status: STATUS.RESOLVED, position: null }, { core: { key: at, slot: 1_000n, market: { status: STATUS.RESOLVED, resolvedNum: 1n, resolvedDen: 1n }, portfolio: { capital: 0n, totalLockedMm: 0n, legs: [{ market: at, posPnl: 300n * U }] } } }) }];
    h.left = [{ ...old(key()), position: undefined, free: 7n * U }]; show(); await waitFor(() => expect(text("lean-summary-waits")).toBe("$307.00")); expect(said()).toMatch(/\$307\.00 waiting for you/); cleanup();
    // a market off the list that still has a position, or does not say: no figure
    h.items = []; h.left = [{ ...old(key()), free: 7n * U }]; show(); await none("$90.00");
    h.left = [{ ...old(key()), position: undefined, free: null }]; show(); await none("$90.00");
  });
  it("01 a market just emptied is not said to have $0.00 waiting while its box is open, and under a cent is said as that", async () => {
    const m = market("WIF", { equity: 25n * U }); h.items = [m]; const r = render(page()); fireEvent.click(await screen.findByTestId("portfolio-idle-withdraw"));
    h.items = [{ ...m, seat: { ...m.seat!, account: { ...m.seat!.account, capital: 0n, equity: 0n } } }]; r.rerender(page());
    await waitFor(() => expect(screen.queryByTestId("portfolio-idle-withdraw")).toBeNull()); expect(text("portfolio-idle")).not.toMatch(/Waiting for you|\$/); expect(screen.getByTestId("portfolio-desk")).toBeTruthy(); cleanup();
    h.items = [market("WIF", { equity: 4_000n })]; show(); await waitFor(() => expect(text("portfolio-idle")).toContain("under $0.01"));
  });

  it("02 liquidity is only called free in a market that runs, whose records were read", async () => {
    const ends = market("RAY", { mine: true, more: { status: STATUS.WINDDOWN, limitsInput: limits(5n * U) } }), unread = market("WIF", { mine: true, more: { limitsInput: null, trading: undefined } }), open = market("BONK", { mine: true, more: { limitsInput: limits() } }), held = market("POPCAT", { mine: true, more: { limitsInput: limits(5n * U) } });
    h.items = [ends, unread, open, held]; show(); const card = (m: typeof ends) => text(`lean-my-market-${m.address.toBase58()}`); await screen.findByTestId("lean-my-markets-list");
    expect(card(ends)).not.toMatch(/What you started with stays in/); expect(card(unread)).not.toMatch(/What you started with stays in/); expect(card(open)).toMatch(/What you started with stays in/); expect(card(held)).toMatch(/Held while positions are open/);
  });
  it("the card names no free amount that was not read, and says nothing stays once a day has gone by without a price", async () => {
    const day = 216_000n, m = (a: string, dtSlots: bigint) => market(a, { mine: true, more: { limitsInput: limits(), oracle: { dtSlots, maxStalenessSlots: 600n } } }), quiet = m("BONK", 700n), old = m("WIF", 3n * day);
    h.items = [quiet, old]; show(); const card = (x: typeof old) => text(`lean-my-market-${x.address.toBase58()}`); await screen.findByTestId("lean-my-markets-list");
    expect(card(quiet)).toMatch(/What you started with stays in/); expect(card(old)).not.toMatch(/stays in/); expect(`${card(quiet)}${card(old)}`).not.toMatch(/Free above/);
  });

  it.each(["itemsError", "addonsError"] as const)("03 a refused market list (%s): a dash and \"at least\", not loading for ever", async (what) => {
    h.items = undefined; h[what] = "429"; show(); await waitFor(() => expect(text("portfolio-total")).toBe("$1,000.00")); expect(text("portfolio-total-part")).toMatch(/^At least/);
    for (const id of ["lean-summary-equity", "portfolio-markets-worth", "lean-summary-pnl"]) expect(text(id)).toBe("–");
    expect(screen.queryByTestId("portfolio-positions-loading")).toBeNull(); expect(text("lean-positions-unread")).toMatch(/could not be read/); expect(screen.queryByTestId("lean-no-positions")).toBeNull(); cleanup();
    render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanWallet /></SWRConfig>); expect(text("lean-wallet-in-markets")).toBe("–");
  });
  it("03 a balance that could not be read says so", async () => {
    let d: ReturnType<typeof useLeanData> | null = null; const adapter = { getMarkets: async () => [], findAccount: async () => null, quoteTokenAccount: async () => key() }, conn = { getTokenAccountBalance: async () => { throw new Error("429 Too Many Requests"); } };
    const Probe = () => { d = useLeanData(adapter as never, conn as never, me); return null; }; render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><Probe /></SWRConfig>);
    await waitFor(() => expect(d!.error).toBeTruthy()); expect(d!.tokenBalance).toBeUndefined();
  });
  it("03 fees of one market that were not read are not counted as nothing", async () => {
    const own = { trading: { stage: "ready", lpEquity: 0n, lpAuth: key() }, lpAuth: key() }, a = market("RAY", { mine: true, more: { ...own, record: key() } }), b = market("WIF", { mine: true, more: { ...own, record: key() } }); h.items = [a, b];
    h.earnings = async () => new Map([fee(a, 10n * U)]); show(); await waitFor(() => expect(text("portfolio-total-part")).toMatch(/^At least/)); expect(text("portfolio-markets-worth")).toBe("–"); expect(text("portfolio-total")).toBe("$1,010.00");
  });

  it("04 fees that wait in an ended market stay in sight with their button, and so does the answer of the claim", async () => {
    const m = market("RAY", { mine: true, more: { status: STATUS.RESOLVED, record: key(), trading: { stage: "no-liquidity", lpEquity: 0n, lpAuth: me } } }), id = m.address.toBase58(); h.items = [m]; let waits = 50n * U;
    h.earnings = async () => new Map([fee(m, waits, 50n * U - waits)]); h.onPlan = () => { waits = 0n; }; show();
    const claim = await screen.findByTestId(`earnings-claim-${id}`); expect(text(`earnings-claimable-${id}`)).toBe("$50.00"); expect(screen.queryByTestId("lean-my-markets-ended-toggle")).toBeNull();
    fireEvent.click(claim); await waitFor(() => expect(text(`earnings-said-${id}`)).toBe("$50.00 is in your wallet."));
  });

  it("05 a market that only its feed names counts in the feed's unit, in the history and in its row; without one there is no count", async () => {
    const m = market(null, { long: true, more: { unlisted: true } }), k = m.address.toBase58(); h.items = [m]; h.trades = [{ slab_address: k, side: "long", size: "10000000", price: 1, tx_signature: "s", leg_index: 0, created_at: new Date().toISOString(), is_liquidation: false }];
    h.names = new Map([[k, { name: "Fartcoin", mint: "M", unitExp: -9 }]]); show(); await waitFor(() => expect(text("lean-portfolio-history-row")).toContain("10,000 at $0.001")); expect(text("lean-position-size")).toBe("$200.00"); expect(text("lean-position-row")).toContain("2,000"); expect(text("lean-position-mark")).toBe("$0.1"); cleanup();
    const other = market(null, { long: true, more: { unlisted: true } }); h.items = [other]; h.trades = [{ ...(h.trades![0] as object), slab_address: other.address.toBase58() }] as never; h.names = new Map(); show(); await waitFor(() => expect(text("lean-position-name")).toBe("Unnamed market")); expect(text("lean-portfolio-history-row")).toMatch(/\$10\.00–$/); expect(screen.queryByTestId("lean-position-mark")).toBeNull();
  });

  it("06 the SOL of the wallet before is never shown as another's", async () => {
    const other = key(); h.sol = async (w) => { if (w === other.toBase58()) throw new Error("429"); return 5_234_500_000; }; const at = () => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><LeanWallet /></SWRConfig>;
    const r = render(at()); await waitFor(() => expect(text("lean-wallet-sol")).toBe("5.2345 SOL")); h.wallet = other; r.rerender(at()); await waitFor(() => expect(text("lean-wallet-sol-error")).toMatch(/could not be read/i)); expect(text("lean-wallet-sol")).toBe("–");
  });

  it("07 the answer of a withdrawal stays when its market leaves the list with the money, until the box is shut", async () => {
    const m = market("RAY", { equity: 50n * U, more: { unlisted: true } }); h.items = [m]; h.desk = { view: null, busy: null, status: { text: "Withdrawn to your wallet." } }; const r = render(page());
    fireEvent.click(await screen.findByTestId("portfolio-idle-withdraw")); const box = screen.getByTestId("portfolio-desk"); h.items = []; r.rerender(page());
    expect(screen.getByTestId("portfolio-desk")).toBe(box); expect(text("seat-status-stub")).toBe("Withdrawn to your wallet."); expect(text("portfolio-idle")).toContain("RAY"); expect(said()).not.toMatch(/No position/);
    fireEvent.click(screen.getByTestId("portfolio-desk-shut")); expect(screen.queryByTestId("portfolio-idle")).toBeNull(); expect(document.activeElement?.id).toBe("positions"); await waitFor(() => expect(screen.getByTestId("lean-no-positions")).toBeTruthy());
  });

  it("the profit says when funding is not in it", async () => {
    const m = market("RAY", { long: true }); h.items = [m]; h.entry = 90n * U; h.live = { state: "live", px: 100n * U }; show(); await waitFor(() => expect(text("lean-position-before-funding")).toBe("before funding")); expect(text("lean-position-pnl")).toMatch(/before funding$/);
  });
  it("the loss buffer says how long it takes to leave, without a press", async () => {
    const at = key(); h.items = [market("RAY", { mine: true, more: { address: at } })]; h.buffers = [{ address: key(), worth: 5n * U, request: null, cooldownUntil: 0n, receipt: { shares: 1n }, pool: { market: at, pool: { dex: key() }, slot: 100n, withdrawDelaySlots: 1_500n } }]; show();
    const row = await screen.findByTestId("buffer-row"); const seen = row.cloneNode(true) as HTMLElement; seen.querySelectorAll("[role=note]").forEach((x) => x.remove()); expect(seen.textContent).toContain("Withdraw takes 10 min");
  });
});

describe("older addresses", () => {
  it.each(["?tab=markets", "#markets"])("/portfolio%s goes to my markets", async (at) => {
    window.history.replaceState(null, "", `/portfolio${at}`); h.items = [market("WIF", { mine: true })];
    const to = vi.fn(); Element.prototype.scrollIntoView = function (this: Element) { to(this.id); }; show(); await waitFor(() => expect(to).toHaveBeenCalledWith("markets"));
  });
  it("/my-markets, /earn and /stake lead to the part about markets", () => { render(<LeanToMyMarkets />); expect(h.replaced).toEqual(["/portfolio#markets"]); expect(screen.getByTestId("lean-moved-link").closest("a")!.getAttribute("href")).toBe("/portfolio#markets"); });
});

describe("sums and names", () => {
  it("a sum with an unknown part is unknown, one that waits waits, and what is known is a least", () => {
    expect([addUp([1n, 2n]), addUp([1n, null]), addUp([1n, undefined, null])]).toEqual([3n, null, undefined]); expect([atLeast([1n, null, 2n]), atLeast([null, undefined])]).toEqual([3n, null]);
  });
  it("a relay's feed gives the token's name and picture; a feed nobody lists gives none", () => {
    const feed = key(), relay = { sourceAccount: feed, sourceFeedId: Buffer.alloc(32, 7) } as never, f = { feed: feed.toBase58(), mint: "M", displaySymbol: "1000Fartcoin", unitExp: -9, flags: [] };
    expect(nameOfRelay(relay, { feeds: [f] } as never)).toMatchObject({ name: "Fartcoin", mint: "M", unitExp: -9 });
    expect(nameOfRelay(relay, { feeds: [] })).toBeNull(); expect(nameOfRelay(relay, null)).toBeNull();
  });
});

describe("money that waits in a market without a position goes to the wallet with one press (F47)", () => {
  const flat = () => ({ account: { positions: [] } }), stand = (o: object = {}) => ({ view: flat(), busy: null as string | null, status: null as unknown, leave: vi.fn(async () => true), ...o });
  const tree = () => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanPortfolio /></SWRConfig>;
  const press = async (d: object) => { h.items = [market("RAY", { equity: 50n * U })]; h.desk = d; const r = render(tree()); const b = await screen.findByTestId("portfolio-idle-withdraw"); expect(b.textContent).toBe("Send to wallet"); fireEvent.click(b); return r; };
  it("asks the wallet once, for all of it, however often the page is drawn, also after the wallet said no", async () => {
    const d = stand(), r = await press(d); expect(d.leave.mock.calls).toEqual([[]]);
    h.desk = { ...d, busy: "withdraw" }; r.rerender(tree()); h.desk = { ...d, busy: null, status: { tone: "bad", text: "You closed the wallet's window." } }; r.rerender(tree()); r.rerender(tree());
    expect(d.leave).toHaveBeenCalledTimes(1); expect(screen.getByTestId("seat-money-stub")).toBeTruthy(); // the box with its own button stays
  });
  it("waits for the account to be read and for a press that is out", async () => {
    const d = stand({ view: undefined }), r = await press(d); expect(d.leave).not.toHaveBeenCalled();
    h.desk = { ...d, view: flat(), busy: "close" }; r.rerender(tree()); expect(d.leave).not.toHaveBeenCalled(); h.desk = { ...d, view: flat(), busy: null }; r.rerender(tree()); expect(d.leave).toHaveBeenCalledTimes(1);
  });
  it("a position that the read finds after all: nothing is sent, its close is shown", async () => { const d = stand({ view: { account: { positions: [{}] } } }); await press(d); expect(d.leave).not.toHaveBeenCalled(); expect(screen.getByTestId("seat-close-stub")).toBeTruthy(); });
  it("opening the box of a position sends nothing", async () => {
    const d = stand({ view: { account: { positions: [{}] } } }); h.items = [market("RAY", { long: true })]; h.desk = d; const r = render(tree()); fireEvent.click(within(await screen.findByTestId("lean-position-row")).getByRole("button", { name: /Close/ })); expect(screen.getByTestId("portfolio-desk")).toBeTruthy();
    h.desk = { ...d, view: flat() }; r.rerender(tree()); expect(d.leave).not.toHaveBeenCalled();
  });
});
