// @vitest-environment happy-dom
/**
 * What a press of Close says before anything is sent, on the three REAL places that can close a position (order ticket, positions table, limits list), and the emergency page, over one
 * real useMarketLimits as the app mounts it; only the send flows are stand-ins. No place that closes ever offers to end the market.
 */
import { it, expect, vi, afterEach, beforeEach, describe } from "vitest";
import { createContext, useContext } from "react";
import { act, render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fixtureLimits } from "./addons/limits-fixture";

const h = vi.hoisted(() => ({ calls: [] as unknown[], ends: [] as unknown[], me: null as unknown, acctBusy: null as string | null, items: [] as unknown[], answer: null as unknown, check: null as unknown, hang: false, n: 0, Ctx: null as unknown, slab: "" }));
const k = () => Keypair.generate().publicKey, U = 1_000_000n, cfg = k(), A = k();
h.me = k(); h.slab = A.toBase58();
const ready = tradingStateOf({ cfg: { rxLong: k(), rxShort: k(), lpAuth: k() }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const OLD = { dtSlots: 5_000n, maxStalenessSlots: 1_500n };
const item = (o: object = {}) => ({ address: A, label: "SOL", asset: "SOL", markPrice: 100n * U, funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, riskCfg: cfg, position: { side: "long", notional: U }, nowSlot: 1n, creator: k(), trading: ready, status: 0, oracle: OLD,
  limitsInput: { ...fixtureLimits, taker: { signed: U, recSigned: U } }, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1n, markPrice: 100n * U }, ...o });
vi.mock("next/link", () => ({ default: ({ children, href, ...p }: { children: React.ReactNode; href: string }) => <a href={href} {...p}>{children}</a> }));
vi.mock("next/navigation", () => ({ useParams: () => ({ slab: h.slab }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), readMarketItems: async () => { if (h.hang && h.n++) await new Promise(() => {}); return h.items; }, visibleItems: (x: unknown[]) => x }));
vi.mock("@/lib/engine/addons/views/close", async (o) => ({ ...(await o<object>()),
  closeRcPositionFlow: async (d: { onStatus?: (t: string) => void }, a: { yes?: unknown }) => { h.calls.push(a.yes ?? null); d.onStatus?.("Checking…"); if (h.answer && !a.yes) throw h.answer; return { signature: "s" }; },
  endMarketFlow: async (_d: unknown, a: { sure?: boolean }) => { h.ends.push(!!a.sure); if (h.answer) throw h.answer; return a.sure ? { signature: "s" } : h.check; } }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({ ...(await o<object>()), useLeanMarkets: () => useContext(h.Ctx as React.Context<never>), useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanAccount: () => ({ wallet: h.me, account: { address: h.me, equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [] }, tokenBalance: 0n, vault: null, actions: { busy: h.acctBusy, status: null, error: null }, refresh: async () => {}, quoteDecimals: 6 }), useLeanAppFaucet: () => ({ enabled: false }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null }), useIndexerTrades: () => ({ rows: [], error: null }) }));
h.Ctx = createContext(null);
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { CloseAnswer, type Offer } from "@/lib/engine/addons/views/close";
import { PositionsTable } from "@/components/lean/app/shared";
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import LeanEndMarket from "@/components/lean/app/pages/LeanEndMarket";

type Page = "ticket" | "table" | "list" | "end";
const App = ({ page }: { page: Page }) => {
  const m = useMarketLimits({} as never, h.me as PublicKey), C = h.Ctx as React.Context<unknown>;
  return (
    <C.Provider value={{ ...m, loaded: true, addonsError: null, nameOf: () => "SOL-PERP" }}>
      <button data-testid="reread" onClick={() => void m.refresh()} />
      <div data-testid="page">{page === "ticket" ? <LeanTrade /> : page === "table" ? <PositionsTable /> : page === "end" ? <LeanEndMarket /> : <MarketLimitsList data={m} connected wallet={h.me as PublicKey} />}</div>
      {page === "list" && <button data-testid="list-close" onClick={() => void m.closePosition(cfg)} />}
    </C.Provider>
  );
};
const ui = (page: Page) => <SWRConfig value={{ provider: () => new Map() }}><App page={page} /></SWRConfig>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 40)); });
const click = async (id: string, n = 0) => { await act(async () => { fireEvent.click(screen.getAllByTestId(id)[n]!); }); await settle(); };
/** the place itself: the trade page also carries the table */
const PLACE = { ticket: "lean-ticket", table: "lean-positions", list: "limits-panel", end: "lean-end-page" }, CLOSE = { ticket: "lean-close-position", table: "lean-position-close", list: "list-close", end: "lean-end-start" };
const start = async (page: Page) => { const r = render(ui(page)); await settle(); await click(CLOSE[page]); return r; };
const said = (page: Page) => within(screen.getByTestId(PLACE[page])).getByTestId("lean-close-answer").textContent;
const answer = (offers: Partial<Offer>[], why: CloseAnswer["why"] = null, price: object = {}) => new CloseAnswer({ mark: 100n * U, ageSlots: 5_000n, long: true, held: 5n * U, ...price }, offers.map((o) => ({ px: 100n * U, cost: 0n, limitPx: 99n * U, ...o })), why);
const reread = async (o: object) => { h.items = [item(o)]; await click("reread"); };
beforeEach(() => { vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); h.calls = []; h.ends = []; h.hang = false; h.n = 0; h.acctBusy = null; h.answer = null; h.check = null; h.items = [item()]; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe.each<Exclude<Page, "end">>(["ticket", "table", "list"])("Close on the %s", (page) => {
  it("says the last price, its age, the cost and the worst price; yes sends exactly that offer", async () => {
    h.answer = answer([{ px: 98_500_000n, cost: 7_500_000n, limitPx: 97_515_000n }]); await start(page);
    expect(said(page)).toBe("SOL-PERP: The last price, $100, is 33 min old.You can close all of it at $98.5 now. It costs $7.5 against the last price. Worst price $97.515.Close at $98.5");
    h.calls = []; await click("lean-close-yes"); expect(h.calls).toEqual([(h.answer as CloseAnswer).offers[0]]); expect(screen.queryByTestId("lean-close-answer")).toBeNull();
  });
  it("offers a deposit and a part, each with its own button", async () => {
    h.answer = answer([{ deposit: 2_320_000n }, { qty: 3n * U }]); await start(page);
    expect(said(page)).toBe("SOL-PERP: The last price, $100, is 33 min old.If you add $2.32 of collateral, you can close all of it at $100 now. Worst price $99.Add $2.32 and close at $100You can close 3.00 of your 5.00 at $100 now. Worst price $99.Close 3.00 at $100");
    h.calls = []; await click("lean-close-yes", 1); expect(h.calls).toMatchObject([{ qty: 3n * U }]);
  });
  it.each([
    [{ code: 106, money: false, wallet: 0n }, "This market's price is 33 min old, and the pool cannot take your position at it. You can try again as soon as a price arrives."],
    [{ code: 1031, money: false, wallet: 0n }, "This market's price is 33 min old, and the pool cannot take your position at it. You can try again as soon as a price arrives."],
    [{ code: 107, money: true, wallet: 0n }, "This close needs more collateral, and there is no USDC in your wallet. Get more USDC, then press Close again."],
    [{ code: 107, money: true, wallet: 3n * U }, "This close needs more collateral than the $3 in your wallet. Get more USDC, then press Close again."],
  ])("nothing goes (%o): why, a button to try again, and not a word about ending the market", async (why, text) => {
    h.answer = answer([], why); await start(page); expect(said(page)).toBe(`SOL-PERP: ${text}Try again`);
    expect(screen.getByTestId(PLACE[page]).textContent).not.toMatch(/end this market|for everyone/i); expect(screen.queryByTestId("lean-end-market")).toBeNull();
    h.calls = []; await click("lean-close-again"); expect(h.calls).toEqual([null]); expect(h.ends).toEqual([]);
  });
});

describe("the answer", () => {
  it("on a live price names the refusal", async () => { h.answer = answer([], { code: 1031, money: false, wallet: 0n }, { ageSlots: undefined }); await start("table"); expect(said("table")).toBe("SOL-PERP: The network refuses this close right now: LP exposure rule (1031). Nothing was sent. You can try again later.Try again"); });
  it("the network did not answer: says it may be refused, and can be sent", async () => {
    h.answer = answer([{ untested: true, px: null }]); await start("table"); expect(said("table")).toContain("The network did not answer the test of this close, so it may be refused. You can still send it. Worst price $99.Close anyway"); await click("lean-close-yes"); expect(h.calls.at(-1)).toMatchObject({ untested: true });
  });
  it.each<[string, object, string]>([["price back", { oracle: { dtSlots: 0n, maxStalenessSlots: 1_500n } }, "A new price has arrived."], ["market ended", { status: 1 }, "This market has ended."]])("live: a read after the press says %s, and Close is one press away", async (_n, now, text) => {
    h.answer = answer([], { code: 106, money: false, wallet: 0n }); await start("table"); await reread({}); expect(said("table")).toContain("33 min old");
    await reread(now); expect(said("table")).toBe(`SOL-PERP: ${text}Close now`); h.calls = []; await click("lean-close-again"); expect(h.calls).toEqual([null]);
  });
  it("is not judged by a list read from before the press, nor by a list without an age", async () => {
    h.items = [item({ oracle: { dtSlots: 0n, maxStalenessSlots: 1_500n } })]; h.hang = true; h.answer = answer([]); await start("table"); expect(said("table")).not.toContain("new price"); cleanup();
    h.hang = false; h.items = [item({ oracle: undefined })]; await start("table"); await reread({ oracle: undefined, nowSlot: 2n }); expect(said("table")).not.toContain("new price");
  });
  it.each<Exclude<Page, "end" | "list">>(["ticket", "table"])("its buttons on the %s are held while the account has a wallet window open, as Close is", async (page) => {
    h.answer = answer([{}]); const r = await start(page); h.acctBusy = "withdraw"; r.rerender(ui(page)); await settle(); for (const b of screen.getAllByTestId("lean-close-yes")) expect((b as HTMLButtonElement).disabled).toBe(true);
  });
  it("leaves no progress text behind, and still names a market the list does not have any more", async () => {
    h.answer = answer([{}]); await start("table"); expect(screen.queryByTestId("lean-trade-status")?.textContent ?? "").toBe(""); h.items = []; await click("reread"); expect(said("table")).toMatch(/^SOL-PERP/);
  });
});

it("the order ticket says price and age before the press, only for a reduction on an old price", async () => {
  render(ui("ticket")); await settle(); expect(screen.queryByTestId("lean-ticket-old-price")).toBeNull();
  await click("lean-side-short"); expect(screen.getByTestId("lean-ticket-old-price").textContent).toBe("This order closes at the last price, $100.00 (last update 33 min ago). You see what goes and what it costs before you sign.");
  await reread({ oracle: { dtSlots: 0n, maxStalenessSlots: 1_500n } }); expect(screen.queryByTestId("lean-ticket-old-price")).toBeNull();
});

describe("the emergency page", () => {
  const word = async (v: string) => { await act(async () => { fireEvent.change(screen.getByTestId("lean-end-word"), { target: { value: v } }); }); };
  const sure = () => screen.getByTestId("lean-end-market") as HTMLButtonElement;
  it("is reached from Market info > Advanced, and from nowhere in the ticket or the table", async () => {
    render(ui("ticket")); await settle(); const l = screen.getAllByTestId("lean-end-link"); expect(l).toHaveLength(1); expect(l[0]!.getAttribute("href")).toBe(`/trade/${h.slab}/end`); expect(within(screen.getByTestId("lean-market-info")).getByTestId("lean-end-link")).toBe(l[0]);
  });
  it("says it is for everyone; checks first; then what is left, and ends only after the word", async () => {
    h.check = { mark: 100n * U, capital: 960n * U, pending: 5n * U, money: false }; await start("end"); expect(h.ends).toEqual([false]);
    expect(screen.getByTestId("lean-end-page").textContent).toContain("This ends SOL-PERP for everyone, for good"); expect(screen.getByTestId("lean-end-check").textContent).toContain("your position closes at the last price, $100 (last update 33 min ago), and $960 is free in your account. Your gain of $5 is paid when the market is settled, and can come to less.");
    expect(sure().disabled).toBe(true); await word("en"); expect(sure().disabled).toBe(true); await word("end"); expect(sure().disabled).toBe(false); await click("lean-end-market"); expect(h.ends).toEqual([false, true]);
  });
  it("a close goes: that is offered, and there is no button to end it", async () => { h.answer = answer([{ qty: 3n * U }]); await start("end"); expect(said("end")).toContain("Close 3.00 at $100"); expect(screen.queryByTestId("lean-end-market")).toBeNull(); expect(screen.queryByTestId("lean-end-check")).toBeNull(); await click("lean-close-yes"); expect(h.calls).toMatchObject([{ qty: 3n * U }]); });
  it("a close goes by the time of the second press: the button goes, the close is offered", async () => { h.check = { mark: 100n * U, capital: 0n, pending: 0n, money: true }; await start("end"); expect(screen.getByTestId("lean-end-check").textContent).toContain("With more USDC there it may close without ending the market."); h.answer = answer([{}]); await word("END"); await click("lean-end-market"); expect(said("end")).toContain("You can close all of it"); expect(screen.queryByTestId("lean-end-market")).toBeNull(); });
  it("is for somebody with a position there; an age the list does not know does not lock them out", async () => {
    h.items = [item({ position: null })]; render(ui("end")); await settle(); expect(screen.getByTestId("lean-end-none").textContent).toContain("no position"); expect(screen.queryByTestId("lean-end-start")).toBeNull(); cleanup();
    h.items = [item({ oracle: undefined })]; render(ui("end")); await settle(); expect((screen.getByTestId("lean-end-start") as HTMLButtonElement).disabled).toBe(false);
  });
});
