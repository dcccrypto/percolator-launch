// @vitest-environment happy-dom
/** Five strangers walked the app on 28 and 29 December (gem-visitors-1229): one block for each finding that cost trust. A press runs through the real desk (useSeat), the real runPlan, the real toast and box; only the network is made here. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { ReactNode } from "react";

const m = vi.hoisted(() => ({
  wallet: null as any, account: { wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }, lane: null as any, items: undefined as unknown[] | undefined, old: (_: string): unknown => undefined, trades: undefined as unknown[] | undefined,
  readSeatView: vi.fn(), readPool: vi.fn(), plan: vi.fn(), asks: vi.fn(), sends: vi.fn(), fees: vi.fn(), names: vi.fn(), holds: vi.fn(), together: false, rows: undefined as unknown[] | undefined,
}));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planEnter: (...a: unknown[]) => m.plan(...a), planDropClose: (...a: unknown[]) => m.plan(...a) }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: (...a: unknown[]) => m.fees(...a), planClaim: (...a: unknown[]) => m.plan(...a) }));
/** one approval for all of them, as open.ts asks for it */
vi.mock("@/lib/engine/addons/launcher/open", async (o) => ({ ...(await o<object>()), canSignTogether: () => m.together, sendStep: async () => { await m.sends(); return "sig"; }, signTogether: async (d: { wallet: { signAllTransactions(t: unknown[]): Promise<unknown> } }, plans: unknown[]) => { await m.holds(); return d.wallet.signAllTransactions(plans); } }));
/** plan, then the wallet, then the network: as send.ts does it */
vi.mock("@/lib/engine/send", async (o) => ({ ...(await o<object>()), sendWithRetry: async (a: { check?(): void; plan(): Promise<unknown>; wallet: { signTransaction(t: unknown): Promise<unknown> } }) => { for (;;) { a.check?.(); const plan = await a.plan(); await a.wallet.signTransaction({}); try { await m.sends(); } catch (e) { if (e instanceof Error && e.message === "transient") continue; throw e; } return { signature: "sig", plan }; } } }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerTrades: () => ({ enabled: true, error: null, rows: m.trades }), useIndexerEvents: () => ({ enabled: true, error: null, rows: undefined }) }));
vi.mock("@/lib/engine/addons/views/market-names", async (o) => ({ ...(await o<object>()), namesOf: (...a: unknown[]) => m.names(...a) }));
vi.mock("@/hooks/lean/addons/useMarketNames", () => ({ useOldNames: (_c: unknown, _m: unknown, coming?: boolean) => (k: string) => (coming ? undefined : m.old(k)) }));
const app = { addons: { ctx: { conn: {}, dep: {} }, caps: { tokenMarkets: {} }, loaded: true } };
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => app, useLeanMarkets: () => ({ items: m.items, refresh: async () => {} }), useLeanAccount: () => ({ ...m.account, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));

import { SeatClose, SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { useClaim } from "@/components/lean/addons/CreatorEarnings";
import { moneyToast } from "@/components/lean/addons/money-toast";
import { TradeFramePage } from "@/components/lean/app/trade/TradeFrame";
import * as pages from "@/components/lean/app/pages";
import { Positions } from "@/components/lean/app/terminal/Positions";
import { Liquidations, Trades } from "@/components/lean/app/terminal/Trades";
import { useLostOrder } from "@/components/lean/app/terminal/lost-order";
import { useOrderToast } from "@/components/lean/app/terminal/order-toast";
import { History } from "@/components/lean/app/pages/portfolio/History";
import { Positions as PortfolioPositions } from "@/components/lean/app/pages/portfolio/Positions";
import { useNamed } from "@/components/lean/app/pages/portfolio/names";
import { useOrderedMarkets } from "@/components/lean/app/shared";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { runPlan } from "@/lib/engine/addons/context";
import { forgetNames, known } from "@/lib/engine/addons/views/known-names";
import { ALONE } from "@/lib/engine/addons/seat/words";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { APPROVED, PREPARING, asksWallet, buttonWord } from "@/lib/engine/wallet-words";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, P = fixtureLimits.market.markPrice, calm = (ms = 20) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const text = (id: string) => screen.getByTestId(id).textContent ?? "";
beforeEach(() => { vi.clearAllMocks(); forgetNames(); m.wallet = null; m.account = { wallet: null, tokenBalance: 5_000n * U }; m.items = undefined; m.old = () => undefined; m.trades = undefined; m.together = false; m.sends.mockResolvedValue(undefined); });
afterEach(() => { cleanup(); act(() => __clearToastsForTest()); __forgetTypedForTest(); window.sessionStorage.clear(); window.localStorage.clear(); });

const item = (o: object = {}) => ({ address: k(), label: "WIF", asset: "WIF", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), bySeat: true, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const still = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: async () => true, enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true, ...o }) as unknown as SeatDesk;

describe("1: what is on its way says so, it is never an empty box", () => {
  /** the words somebody can see in a piece of a page: no labels for a screen reader, nothing hidden */
  const seen = (el: Element) => (el.textContent ?? "").trim();
  it("the trade page before its code is there: every panel has words or bars in it, the positions their own", () => {
    const at = document.createElement("div"); at.innerHTML = renderToStaticMarkup(<TradeFramePage />);
    const panels = [...at.querySelectorAll(".bg-panel")]; expect(panels.length).toBeGreaterThanOrEqual(5);
    for (const p of panels) expect(!!seen(p) || !!p.querySelector(".animate-pulse, button"), p.outerHTML.slice(0, 160)).toBe(true);
    const mine = at.querySelector('[data-testid="lean-early-positions"]')!; expect(seen(mine)).toMatch(/^Positions.*loading/);
  });
  it("the chart's place says that it loads also before there is a line to see", () => {
    const at = document.createElement("div"); at.innerHTML = renderToStaticMarkup(<TradeFramePage />); const line = at.querySelector('[data-testid="lean-early-line"]')!, words = line.nextElementSibling!;
    expect(line.hasAttribute("data-painted")).toBe(false); expect(words.className).not.toMatch(/(^|\s)hidden(\s|$)/); expect(words.textContent).toContain("The chart is loading.");
  });
  it.each(["LeanPortfolio", "LeanStake", "LeanLeaderboard", "LeanCreate", "LeanFaucet"] as const)("%s while its code is on the way", (name) => {
    const Page = pages[name] as React.FC, r = render(<Page />); const box = r.container.querySelector('[aria-busy="true"]')!; expect(box).toBeTruthy(); expect(seen(box)).toMatch(/is loading\.$/); expect(box.getAttribute("role")).toBe("status");
    if (name === "LeanPortfolio") expect(seen(box)).toBe("Your portfolio is loading.");
  });
  it("the positions while the chain is being read", () => {
    const wallet = k(); render(<Positions p={{ rows: undefined, markets: { items: undefined, refresh: async () => {} }, account: { wallet } } as never} />);
    expect(text("lean-positions")).toContain("Loading your positions…");
  });
  it("the same on the portfolio", () => {
    render(<PortfolioPositions p={{ positions: { rows: undefined, markets: { items: undefined, status: null, actionError: null, refresh: async () => {} }, account: { wallet: k() } }, left: { data: undefined }, leftKnown: false, unread: false, app } as never} named={() => ({ name: "WIF", per: 1n, mint: null, listed: true })} />);
    expect(text("portfolio-positions-loading")).toBe("Loading your positions…");
  });
  it("a wallet's history, everybody's trades and the liquidations each say what is coming", () => {
    render(<><History trader="me" /><Trades limit={10} testid="a" /><Liquidations testid="l" /></>);
    for (const w of ["Loading your trades…", "Loading trades…", "Loading liquidations…"]) expect(document.body.textContent!.split(w)).toHaveLength(2);
  });
  it("control: read and none there is said as such", () => {
    render(<Positions p={{ rows: [], markets: { items: [], refresh: async () => {} }, account: { wallet: k() } } as never} />); expect(text("lean-positions")).toBe("No open positions.");
  });
});

describe("2: a trade just made is not an 'Older market' without a price", () => {
  const mk = k(), at = mk.toBase58(), trade = { slab_address: at, side: "long", size: "2000000", price: 1.5, fee: 0, tx_signature: "s1", asset_index: 0, leg_index: 0, is_liquidation: false, created_at: new Date().toISOString(), kind: "trade", trader: "me" };
  const listed = () => [item({ address: mk, unitExp: -6 })];
  const Past = () => <History trader="me" />;
  const both = [["portfolio", "lean-portfolio-history-row", () => <Past />], ["trade page", "h-row", () => <Trades trader="me" limit={10} testid="h" />], ["everybody's trades", "a-row", () => <Trades limit={10} testid="a" />]] as const;
  // closing a long is a sale: under "Short" a visitor read a press they never made
  it.each(both)("%s: a fill is called by its direction, Bought or Sold", (_, row, ui) => {
    m.items = listed(); m.trades = [trade, { ...trade, side: "short", tx_signature: "s2" }]; render(ui());
    const [a, b] = screen.getAllByTestId(row).map((r) => r.textContent!);
    expect(a).toContain("Bought"); expect(b).toContain("Sold"); expect(`${a} ${b}`).not.toMatch(/Long|Short/i);
  });
  it("the history's filter uses the same two words", () => {
    m.items = listed(); m.trades = [trade]; render(<Past />);
    expect(screen.getByTestId("history-what").textContent).toBe("AllBoughtSoldForced");
  });
  it.each(both)("%s: while the list of markets is on its way", (_, row, ui) => {
    m.trades = [trade]; const r = render(ui()); expect(text(row)).toContain("Loading…"); expect(text(row)).not.toContain("Older market"); expect(text(row)).not.toContain("–");
    m.items = listed(); r.rerender(ui()); expect(text(row)).toContain("WIF"); expect(text(row)).not.toMatch(/Loading|Older|(?<!me)…/); /* "me…me": the trader */
  });
  it.each(both)("%s: while the name of a market that is on no list is being looked up, and once nobody knows it", (_, row, ui) => {
    m.trades = [trade]; m.items = []; const r = render(ui()); expect(text(row)).toContain("Loading…"); expect(text(row)).not.toContain("Older market");
    m.old = () => null; r.rerender(ui()); expect(text(row)).toContain("Older market"); expect(text(row)).not.toContain("Loading"); expect(text(row)).toContain("–");
  });
  it("a listed market whose feed nobody has looked up yet is not 'Unnamed'", () => {
    m.items = [item({ address: mk, asset: null, official: false, label: "Market 7xKq…1a" })]; let named!: ReturnType<typeof useNamed>; const X = () => { named = useNamed(app.addons.ctx as never, m.items as never, []); return null; };
    const r = render(<X />); expect(named(at)).toMatchObject({ name: "Loading…", pending: true }); m.old = () => null; r.rerender(<X />); expect(named(at).name).toBe("Unnamed market"); expect(named(at).pending).toBeUndefined();
  });
  it("a list kept from the last visit, drawn before the chain can be read: nobody could be asked yet", () => {
    m.items = [item({ address: mk, asset: null, official: false, label: "Market 7xKq…1a" })]; m.old = () => null; const other = k().toBase58(); let named!: ReturnType<typeof useNamed>; const X = ({ ctx }: { ctx: unknown }) => { named = useNamed(ctx as never, m.items as never, [other]); return null; };
    const over = () => { expect(named(at).name).toBe("Unnamed market"); expect(named(other).name).toBe("Older market"); };
    app.addons.loaded = false; try { const r = render(<X ctx={null} />); expect(named(at).name).toBe("Loading…"); expect(named(other).name).toBe("Loading…"); app.addons.loaded = true; r.rerender(<X ctx={app.addons.ctx} />); over(); /* the chain could not be read at all: it does not wait for ever */ r.rerender(<X ctx={null} />); over(); } finally { app.addons.loaded = true; }
  });
  it("a name that another page has shown (trade page, lists, home) is known on the portfolio", () => {
    const it_ = item({ address: mk, asset: "RAY", official: false, unitExp: -9, mint: "M" }), twin = item({ address: k(), asset: "RAY", official: false }); m.items = [it_, twin]; const r = renderHook(() => useOrderedMarkets()), name = r.result.current.nameOf(it_ as never); expect(name).toBe(`RAY · ${at.slice(0, 4)}`); expect(known(at)?.n).toEqual({ name, mint: "M", unitExp: -9 });
  });
  it("a market that the page did not ask for is not waited for", () => {
    m.items = []; let named!: ReturnType<typeof useNamed>; const X = () => { named = useNamed(app.addons.ctx as never, m.items as never, []); return null; }; render(<X />); expect(named(at)).toMatchObject({ name: "Older market" }); expect(named(at).pending).toBeUndefined();
  });
  it("a market that only the older trades know, once the long list is on the page, is looked up and not called 'Older' meanwhile", () => {
    m.items = listed(); m.trades = [trade]; const far = k().toBase58(), r = render(<Past />); expect(text("lean-portfolio-history-row")).toContain("WIF");
    m.trades = [{ ...trade, slab_address: far, tx_signature: "s0" }]; r.rerender(<Past />); expect(text("lean-portfolio-history-row")).toContain("Loading…"); expect(text("lean-portfolio-history-row")).not.toContain("Older market"); m.old = () => ({ name: "RAY", mint: null, unitExp: -6 }); r.rerender(<Past />); expect(text("lean-portfolio-history-row")).toContain("RAY");
  });
  describe("the file holds the long list, so it asks for the names of all of it", () => {
    const far = k().toBase58(); let file: Blob | null = null; const saved = { make: URL.createObjectURL, drop: URL.revokeObjectURL };
    beforeEach(() => { file = null; app.addons.ctx = { conn: {}, dep: {} }; /* nothing is known yet */ vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://index.test"); URL.createObjectURL = (b) => { file = b as Blob; return "blob:x"; }; URL.revokeObjectURL = () => {}; vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ trades: [trade, { ...trade, slab_address: far, tx_signature: "s0" }] }) })); m.items = listed(); m.trades = [trade]; });
    afterEach(() => { URL.createObjectURL = saved.make; URL.revokeObjectURL = saved.drop; vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
    const press = async () => { render(<><Past /><Toaster /></>); await act(async () => { fireEvent.click(screen.getByTestId("history-export")); }); await calm(); };
    it("a market that is not on the page stands in it with its name and its number of tokens", async () => {
      m.names.mockResolvedValue(new Map([[far, { name: "RAY", mint: null, unitExp: -6 }]])); await press(); expect(m.names.mock.calls[0]![1]).toEqual([far]); const lines = (await file!.text()).split("\r\n"); expect(lines[1]).toContain(",WIF,"); expect(lines[2]).toContain(",RAY,"); const numbers = (l: string) => l.split(",").slice(2, 7); expect(numbers(lines[2]!)).toEqual(numbers(lines[1]!)); expect(numbers(lines[2]!)[2]).not.toBe("");
    });
    it("a name that could not be asked for: no file, and it is said", async () => { m.names.mockRejectedValue(new Error("busy")); await press(); expect(file).toBeNull(); expect(document.body.textContent).toContain("Your history could not be read. Try again."); });
    it("nobody there who could be asked: no file either", async () => { const { ctx } = app.addons; m.names.mockResolvedValue(new Map()); (app.addons as { ctx: unknown }).ctx = null; try { await press(); expect(file).toBeNull(); expect(document.body.textContent).toContain("Your history could not be read. Try again."); } finally { app.addons.ctx = ctx; } });
    it("control: nobody knows the name", async () => { m.names.mockResolvedValue(new Map()); await press(); expect((await file!.text()).split("\r\n")[2]).toContain(",Older market,"); });
  });
  it("a name that could not be read is no answer: it is still coming, and asked for again until somebody answers", async () => {
    const { useOldNames } = await vi.importActual<typeof import("@/hooks/lean/addons/useMarketNames")>("@/hooks/lean/addons/useMarketNames"), ctx = { conn: {}, dep: { feedRelay: k() } } as never; m.names.mockRejectedValueOnce(new Error("busy")).mockResolvedValue(new Map()); const seen: unknown[] = [];
    const X = () => { seen.push(useOldNames(ctx, [at])(at)); return null; }; render(<SWRConfig value={{ provider: () => new Map(), errorRetryInterval: 300 }}><X /></SWRConfig>); await calm(); expect(m.names).toHaveBeenCalledTimes(1); expect(new Set(seen)).toEqual(new Set([undefined])); await waitFor(() => expect(seen.at(-1)).toBeNull(), { timeout: 3_000 }); expect(m.names.mock.calls.length).toBeGreaterThan(1);
  });
  it("the file cannot be asked for before the list of markets is there", () => {
    m.trades = [trade]; const r = render(<Past />); expect((screen.getByTestId("history-export") as HTMLButtonElement).disabled).toBe(true); m.items = listed(); r.rerender(<Past />); expect((screen.getByTestId("history-export") as HTMLButtonElement).disabled).toBe(false);
  });
});

/** a wallet with money, a market, and a page with the box and the toast of the trade page */
function market() {
  const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() };
  m.readPool.mockResolvedValue({ pool, cfg: {} }); m.readSeatView.mockResolvedValue(null);
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  m.wallet = { publicKey: me, signTransaction: (t: unknown) => m.asks(t) }; m.account = { wallet: me, tokenBalance: 5_000n * U };
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, lean: { isTransientError: () => false, explainError: (e: Error) => e.message }, dep: { risk: { program }, orderServers: ["ws://x"] } } as never, it_ = item({ riskCfg: cfg, address: pool.market });
  let desk!: SeatDesk;
  const Page = () => { desk = useSeat(ctx, it_ as never, async () => {}); useOrderToast(desk, "WIF", () => "Buy $14.83 WIF"); return <><SeatTicket it={it_} d={desk} buys setBuys={() => {}} quiet /><SeatMoney it={it_} d={desk} /></>; };
  const ui = (on: boolean): ReactNode => <SWRConfig value={{ provider: () => new Map() }}>{on && <Page />}<Toaster /></SWRConfig>;
  return { me, cfg, program, seat: deriveSeat(program, cfg, me)[0] as PublicKey, desk: () => desk, ui };
}
const later = <T,>() => { let ok!: (v: T) => void, no!: (e: Error) => void; const p = new Promise<T>((a, b) => { ok = a; no = b; }); return { p, ok, no }; };
const spoken = () => screen.queryAllByTestId("order-toast").map((x) => x.textContent ?? "").join(" ");

const WALLET = /your wallet|approve in|confirm in wallet/i;
describe("3: the wallet is spoken of while it is asked, not before and not after", () => {
  const buy = async () => { const t = market(), r = render(t.ui(true)); await waitFor(() => expect(t.desk().view).toBeNull()); await calm(); return { ...t, r }; };
  it("a buy on a slow network: preparing, then the wallet, then on its way; toast and button say the same", async () => {
    const plan = later<object>(), answer = later<object>(), net = later<void>(); m.plan.mockReturnValue(plan.p); m.asks.mockReturnValue(answer.p); m.sends.mockReturnValue(net.p);
    const t = await buy(); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "15" } }); await calm(); const button = screen.getByTestId("seat-submit") as HTMLButtonElement; expect(button.disabled).toBe(false);
    act(() => { fireEvent.click(button); }); expect(spoken()).toContain("Preparing…"); expect(spoken()).not.toMatch(WALLET); expect(button.textContent).toContain("Preparing");
    await waitFor(() => expect(m.plan).toHaveBeenCalled()); await calm(); expect(m.asks).not.toHaveBeenCalled(); expect(spoken()).toContain("Preparing…"); expect(spoken()).not.toMatch(WALLET); expect(button.textContent).toContain("Preparing"); expect(button.textContent).not.toMatch(WALLET);
    await act(async () => { plan.ok({ label: "enter" }); }); await waitFor(() => expect(m.asks).toHaveBeenCalledTimes(1)); await calm(); expect(spoken()).toContain("Waiting for your wallet…"); expect(button.textContent).toContain("Confirm in wallet");
    await act(async () => { answer.ok({}); }); await calm(); expect(spoken()).toContain("Approved. Sending…"); expect(spoken()).not.toMatch(WALLET); expect(button.textContent).toContain("Sending"); expect(button.textContent).not.toMatch(WALLET);
    void t; await act(async () => { net.no(new Error("nothing")); }); await calm();
  });
  it("Add money the same, and a refusal in the wallet ends it", async () => {
    const plan = later<object>(), answer = later<object>(); m.plan.mockReturnValue(plan.p); m.asks.mockReturnValue(answer.p); const t = await buy(); let over!: Promise<boolean>;
    act(() => { over = t.desk().enter(10n * U, true); }); await waitFor(() => expect(m.plan).toHaveBeenCalled()); await calm(); expect(spoken()).toMatch(/^Add money · WIFPreparing…/);
    await act(async () => { plan.ok({ label: "enter" }); }); await waitFor(() => expect(m.asks).toHaveBeenCalled()); await calm(); expect(spoken()).toContain("Waiting for your wallet…");
    await act(async () => { answer.no(new Error("User rejected the request.")); await over; }); await calm(); expect(spoken()).toContain("No money moved."); expect(spoken()).not.toContain("Sending");
  });
});

describe("3b: the other buttons and presses", () => {
  const held = (o: object = {}, flat = false) => still({ view: { address: k(), seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: k(), seq: 3n }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 100n * U, positions: flat ? [] : [{ side: "long", size: 10n * U, notional: 10n * P, pendingFunding: 0n, market: k() }] }, slot: 1000n, at: Date.now() }, ...o });
  const WAIT = { tone: "busy", text: "Waiting for your wallet…", wallet: true }, SENT = { tone: "busy", text: "Approved. Sending…" };
  it.each([
    ["seat-deposit", "deposit", (d: SeatDesk) => <SeatMoney it={item()} d={d} />], ["seat-withdraw", "withdraw", (d: SeatDesk) => <SeatMoney it={item()} d={d} />],
    ["seat-ask-close", "ask", (d: SeatDesk) => <SeatClose it={item()} d={d} />],
  ] as const)("%s speaks of the wallet only while it is asked", (id, busy, ui) => {
    m.account = { wallet: k(), tokenBalance: 5_000n * U }; const more = busy === "ask" ? { byWallet: true } : {}, flat = busy === "withdraw", r = render(ui(held({ busy, ...more }, flat))); expect(text(id)).toContain("Preparing"); expect(text(id)).not.toContain("wallet…"); expect(text(id)).not.toContain("Confirm");
    r.rerender(ui(held({ busy, status: WAIT, ...more }, flat))); expect(text(id)).toContain("Confirm in wallet"); r.rerender(ui(held({ busy, status: SENT, ...more }, flat))); expect(text(id)).toContain("Sending"); expect(text(id)).not.toContain("Confirm");
  });
  it("a browser that may trade: its order is not called sent before it is", () => {
    const X = ({ d }: { d: SeatDesk }) => { useOrderToast(d, "WIF", () => "Buy $5 WIF"); return <Toaster />; }, r = render(<X d={still({ mayTrade: true })} />); r.rerender(<X d={still({ mayTrade: true, busy: "buy" })} />); expect(spoken()).toContain("Preparing…"); expect(spoken()).not.toContain("Sent");
    r.rerender(<X d={still({ mayTrade: true, busy: "buy", status: { tone: "busy", stage: "sent", text: "Sent to the price servers" } })} />); expect(spoken()).toContain("Sent. Waiting for the fill");
  });
  it("a press that is planned a second time is prepared again until the wallet is asked again; a step that names itself keeps its name", async () => {
    const said: string[] = [], seenAtPlan: string[] = [], d = { ctx: { conn: {}, lean: { isTransientError: () => true } }, wallet: { publicKey: k(), signTransaction: async (t: unknown) => { said.push("(asked)"); return t; } }, onStatus: (t: string) => said.push(t) } as never;
    m.sends.mockRejectedValueOnce(new Error("transient")); await runPlan(d, "Waiting for your wallet…", async () => { seenAtPlan.push(said.at(-1)!); return { label: "x" } as never; });
    const once = ["Preparing…", "Waiting for your wallet…", "(asked)", "Approved. Sending…"]; expect(said).toEqual([...once, ...once]); expect(seenAtPlan).toEqual(["Preparing…", "Preparing…"]);
    said.length = 0; await runPlan(d, "Creating the market…", async () => ({ label: "x" }) as never); expect(said).toEqual(["Creating the market…", "Waiting for your wallet…", "(asked)", "Creating the market…"]);
  });
  it("a stake, a claim, money for the vault: their toast opens as prepared", () => { render(<Toaster />); act(() => { moneyToast("Add to your vault"); }); expect(spoken()).toBe("Add to your vaultPreparing…"); });
  it.each([[true, "several fees with one approval"], [false, "one after the other"]])("claiming fees (together: %s): %s", async (together) => {
    const read = later<Map<string, unknown>>(), test = later<void>(), answer = later<unknown[]>(), net = later<void>(), me = k(), e = () => ({ market: k(), record: k(), creator: me, claimable: 2n * U, claimed: 0n }), list = [e(), e()], at = (x: object) => new Map(list.map((y) => [y.market.toBase58(), { ...y, ...x }]));
    m.together = together; m.fees.mockReturnValueOnce(read.p).mockResolvedValue(at({ claimable: 0n, claimed: 2n * U })); m.holds.mockReturnValue(test.p); m.plan.mockImplementation(() => test.p.then(() => ({ label: "claim" }))); if (together) m.plan.mockResolvedValue({ label: "claim" }); m.asks.mockReturnValue(answer.p); m.sends.mockReturnValue(net.p);
    m.wallet = { publicKey: me, signTransaction: (t: unknown) => m.asks(t), signAllTransactions: (t: unknown) => m.asks(t) }; let c!: ReturnType<typeof useClaim>; const X = () => { c = useClaim({ conn: {}, lean: { isTransientError: () => false }, dep: {} } as never, me, async () => {}); return <Toaster />; }; render(<X />);
    act(() => { void c.claim("all", list as never); }); await calm(); expect(spoken()).toBe("Claim all feesPreparing…"); await act(async () => { read.ok(at({})); }); await calm(); expect(m.asks).not.toHaveBeenCalled(); expect(spoken()).toBe("Claim all feesPreparing…");
    await act(async () => { test.ok(); }); await calm(); expect(m.asks).toHaveBeenCalledTimes(1); expect(spoken()).toContain("Waiting for your wallet…"); await act(async () => { answer.ok([]); }); await calm(); expect(spoken()).toContain("Approved. Sending…"); await act(async () => { net.ok(); }); await calm(); expect(spoken()).toContain("in your wallet.");
  });
  it.each([[true, "several fees with one approval"], [false, "one market"]])("the wallet says no to a claim (together: %s, %s): from then on nobody waits for it, also while the fees are read once more", async (together) => {
    const no = later<unknown>(), again = later<Map<string, unknown>>(), me = k(), e = () => ({ market: k(), record: k(), creator: me, claimable: 2n * U, claimed: 0n }), list = together ? [e(), e()] : [e()], now = new Map(list.map((y) => [y.market.toBase58(), y]));
    m.together = together; m.fees.mockReset(); m.fees.mockResolvedValueOnce(now).mockReturnValue(again.p); m.holds.mockResolvedValue(undefined); m.plan.mockResolvedValue({ label: "claim" }); m.asks.mockReturnValue(no.p.then(() => { throw new Error("User rejected the request."); }));
    m.wallet = { publicKey: me, signTransaction: (t: unknown) => m.asks(t), signAllTransactions: (t: unknown) => m.asks(t) }; let c!: ReturnType<typeof useClaim>; const X = () => { c = useClaim({ conn: {}, lean: { isTransientError: () => false, explainError: (x: Error) => x.message }, dep: {} } as never, me, async () => {}); return <Toaster />; }; render(<X />);
    act(() => { void c.claim("all", list as never); }); await calm(); expect(m.asks).toHaveBeenCalledTimes(1); expect(spoken()).toContain("Waiting for your wallet…"); await act(async () => { no.ok(null); }); await calm(); expect(m.fees).toHaveBeenCalledTimes(2); expect(spoken()).toContain("Checking what was paid…"); expect(spoken()).not.toMatch(/wallet/i);
    await act(async () => { again.ok(now); }); await calm(); expect(spoken()).not.toContain("Checking"); expect(c.said?.bad).toBe(true);
  });
  it("claiming several fees, and another wallet is chosen before it is asked: nobody is sent to either", async () => {
    const test = later<void>(), me = k(), e = () => ({ market: k(), record: k(), creator: me, claimable: 2n * U, claimed: 0n }), list = [e(), e()], step: string[] = []; m.together = true; m.fees.mockResolvedValue(new Map(list.map((y) => [y.market.toBase58(), y]))); m.holds.mockReturnValue(test.p); m.plan.mockResolvedValue({ label: "claim" });
    const w = (key: PublicKey) => ({ publicKey: key, signTransaction: (t: unknown) => m.asks(t), signAllTransactions: (t: unknown) => m.asks(t) }); m.wallet = w(me); let c!: ReturnType<typeof useClaim>; const X = () => { c = useClaim({ conn: {}, lean: { isTransientError: () => false }, dep: {} } as never, me, async () => {}); return <Toaster />; }, r = render(<X />);
    const eyes = new MutationObserver(() => { step.push(spoken()); }); eyes.observe(document.body, { subtree: true, childList: true, characterData: true }); act(() => { void c.claim("all", list as never); }); await calm(); expect(m.holds).toHaveBeenCalled(); m.wallet = w(k()); r.rerender(<X />); await act(async () => { test.ok(); }); await calm(); eyes.disconnect();
    expect(m.asks).not.toHaveBeenCalled(); expect(step.join(" ")).toContain("Preparing…"); expect(step.join(" ")).not.toContain("Waiting for your wallet"); expect(spoken()).toContain("You switched wallets after you pressed.");
  });
  it("asked a second time because the account changed: the line that says so is the wallet's too", () => {
    expect(asksWallet(ALONE)).toBe(true); expect(buttonWord({ text: ALONE, wallet: true })).toBe("Confirm in wallet"); for (const t of [PREPARING, APPROVED, "The network is busy. Trying again…", "Creating the market…", "Sent to the price servers"]) expect(asksWallet(t), t).toBe(false);
  });
  it.each(["Closed. Working out what goes to your wallet…", "Closed. The network is still confirming what went to your wallet before…"])("after a close, '%s' sends nobody to a wallet that is not asked", (said) => {
    m.account = { wallet: k(), tokenBalance: 5_000n * U }; const r = render(<SeatClose it={item()} d={held({ busy: "withdraw", status: { tone: "busy", text: said } })} />); expect(text("seat-close")).toContain("Preparing"); expect(text("seat-close")).not.toContain("Confirm");
    r.rerender(<SeatClose it={item()} d={held({ busy: "withdraw", status: { tone: "busy", text: "Confirm in your wallet: the money goes to it", wallet: true } })} />); expect(text("seat-close")).toContain("Confirm in wallet");
  });
  it.each([[null, true], ["You switched wallets after you pressed.", false]])("a press that no longer holds (%s) is stopped before its wallet opens, and nobody is sent there", async (changed, named) => {
    const said: string[] = [], opened = vi.fn(); let gone = false; const press = { changed: () => (gone ? changed : null), check: () => {} };
    const d = { ctx: { conn: {}, lean: { isTransientError: () => false } }, press, wallet: { publicKey: k(), signTransaction: async (t: unknown) => { if (press.changed()) throw new Error(changed!); opened(); return t; } }, onStatus: (t: string) => said.push(t) } as never;
    await runPlan(d, "Waiting for your wallet…", async () => { gone = true; return { label: "x" } as never; }).catch(() => {}); expect(opened).toHaveBeenCalledTimes(named ? 1 : 0); expect(said.includes("Waiting for your wallet…")).toBe(named); expect(said[0]).toBe("Preparing…");
  });
  it("cancelling a close says nothing of the wallet before it is asked either", async () => {
    const plan = later<object>(), answer = later<object>(); m.plan.mockReturnValue(plan.p); m.asks.mockReturnValue(answer.p); const t = market(); render(t.ui(true)); await waitFor(() => expect(t.desk().view).toBeNull()); let over!: Promise<boolean>;
    act(() => { over = t.desk().dropClose(); }); await waitFor(() => expect(m.plan).toHaveBeenCalled()); await calm(); expect(spoken()).toContain("Preparing…"); expect(spoken()).not.toMatch(WALLET);
    await act(async () => { plan.ok({ label: "drop" }); }); await waitFor(() => expect(m.asks).toHaveBeenCalled()); await calm(); expect(spoken()).toContain("Waiting for your wallet…"); await act(async () => { answer.no(new Error("User rejected the request.")); await over; });
  });
});

describe("4: without a wallet what would leave it is shown, never $0.00 (1d844ced #4263)", () => {
  it("an amount typed before the wallet is connected", () => {
    render(<SeatTicket it={item()} d={still()} buys setBuys={() => {}} />); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "15" } });
    expect(text("seat-size")).toContain("$"); expect(text("seat-pays")).toContain("$15.00"); expect(text("seat-pays")).not.toContain("$0.00");
  });
  it("control: with one it is what the wallet will show", () => {
    m.account = { wallet: k(), tokenBalance: 5_000n * U }; render(<SeatTicket it={item()} d={still()} buys setBuys={() => {}} />); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "15" } }); expect(text("seat-pays")).toContain("$15.00");
  });
});

describe("5: a page that goes away in the middle of a press is told about on the next one", () => {
  /** what the tab still holds of presses */
  const kept = () => { const s = window.sessionStorage; return Array.from({ length: s.length }, (_, i) => s.key(i)!).filter((x) => x.startsWith("pco-press")); };
  /** a new document in the same tab: nothing of the old one but what the tab keeps */
  const next = async () => { cleanup(); act(() => __clearToastsForTest()); vi.resetModules(); const [{ LeftPress }, toast] = await Promise.all([import("@/components/lean/app/terminal/LeftPress"), import("@/components/lean/kit/toast")]); const T = toast.Toaster; render(<><LeftPress /><T /></>); await calm(); return () => act(() => toast.__clearToastsForTest()); };
  const press = async () => { const plan = later<object>(); m.plan.mockReturnValue(plan.p); m.asks.mockResolvedValue({}); const t = market(), r = render(t.ui(true)); await waitFor(() => expect(t.desk().view).toBeNull()); let over!: Promise<boolean>; act(() => { over = t.desk().enter(10n * U, true); }); await waitFor(() => expect(m.plan).toHaveBeenCalled()); await calm(); expect(kept()).toHaveLength(1); return { t, r, plan, over }; };
  it("Back in the middle of it: the next page says what was left, that its end is not known, and says it once", async () => {
    await press(); const clear = await next(); expect(spoken()).toContain("Add money · WIF"); expect(spoken()).toContain("You left the page before this was over"); expect(spoken()).toContain("not known"); expect(spoken()).not.toMatch(/no money moved|nothing was sent/i);
    clear(); const again = await next(); expect(spoken()).toBe(""); again();
  });
  it("a press that had its last word is not told about again", async () => {
    const p = await press(); await act(async () => { p.plan.no(new Error("No.")); await p.over; }); await calm(); expect(spoken()).toContain("No."); expect(kept()).toEqual([]); await next(); expect(spoken()).toBe("");
  });
  it("a page left inside the app keeps its own toast, and leaves nothing behind once it has ended", async () => {
    const p = await press(); p.r.rerender(p.t.ui(false)); await calm(); expect(spoken()).toContain("Add money · WIF"); await act(async () => { p.plan.no(new Error("No.")); await p.over; }); await calm(); expect(spoken()).toContain("No."); expect(kept()).toEqual([]);
  });
  it("a press that ends without a word leaves nothing behind", () => {
    const X = ({ d }: { d: object }) => { useOrderToast(still(d), "WIF", () => "Buy $5 WIF"); return <Toaster />; }, r = render(<X d={{ of: "w/s/1" }} />); r.rerender(<X d={{ of: "w/s/1", busy: "deposit" }} />); expect(kept()).toEqual(["pco-press:w/s/1"]); r.rerender(<X d={{ of: "w/s/1" }} />); expect(kept()).toEqual([]);
  });
  it("it stands on every page of the app", () => { expect(readFileSync(resolve(__dirname, "../../app/providers.tsx"), "utf8")).toMatch(/LEAN \? <>.*<LeftPress \/>.*<Toaster/); });
  /** the modules of a freshly loaded page, whose toasts are its own */
  const fresh = async () => { vi.resetModules(); const [a, b, c, d, e] = await Promise.all([import("@/components/lean/app/terminal/LeftPress"), import("@/components/lean/kit/toast"), import("@/components/lean/app/terminal/lost-order"), import("@/lib/engine/press-left"), import("@/lib/engine/addons/seat/deposit-note")]); return { ...a, ...b, ...c, ...d, ...e }; };
  /** what this load noted, as an earlier one would have */
  const before = () => { const s = window.sessionStorage; for (let i = 0; i < s.length; i++) { const key = s.key(i)!; s.setItem(key, s.getItem(key)!.replace(/"by":"[^"]*"/, '"by":"before"')); } };
  it("back on the market's page, where the chain shows that the money came in and no order followed: that is said, and the unknown word goes", async () => {
    m.wallet = { publicKey: { toBase58: () => "w" } }; const f = await fresh(); f.keepPress("w/s/9", "Buy $5 WIF"); f.keepDeposit("w/s", { buys: true, amount: 5n * U, capital: 0n, seq: 65_536n, sigs: ["dep"] }); before();
    const X = ({ view }: { view: unknown }) => { f.useLostOrder({ of: "w/s/4", knows: true, mayTrade: true, view, confirmed: async () => true } as never); return <><f.LeftPress /><f.Toaster /></>; }, r = render(<X view={undefined} />); await calm(); expect(spoken()).toContain("You left the page before this was over");
    r.rerender(<X view={{ account: { capital: 5n * U, positions: [] }, seat: { seq: 65_536n } }} />); await calm(); expect(spoken()).toContain("The order was not sent."); expect(spoken()).not.toContain("You left the page");
  });
  it("an old note, one that is broken and one of this page say nothing", async () => {
    const { keepPress, takeLeft } = await import("@/lib/engine/press-left"); const now = Date.now(); keepPress("a/b/1", "Old", now - 11 * 60_000); window.sessionStorage.setItem("pco-press:c/d", "{"); expect(takeLeft("a", now, "another page")).toEqual([]);
    keepPress("a/b/1", "Mine", now); expect(takeLeft("a", now)).toEqual([]); expect(takeLeft("a", now, "another page")).toEqual([{ of: "a/b/1", title: "Mine" }]);
  });
  it("another market's news does not take the word away", async () => {
    m.wallet = { publicKey: { toBase58: () => "w" } }; const f = await fresh(); f.keepPress("w/s/9", "Buy $5 WIF"); before(); render(<><f.LeftPress /><f.Toaster /></>); await calm(); expect(spoken()).toContain(f.LEFT_TEXT); act(() => f.knownNow("other/seat")); expect(spoken()).toContain(f.LEFT_TEXT); act(() => f.knownNow("w/s")); expect(spoken()).toBe("");
  });

});
