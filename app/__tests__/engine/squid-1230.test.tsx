// @vitest-environment happy-dom
/** Six wishes before the launch (30 Dec): the page behind "Trade" right after a launch, a token that cannot have a market, the starting money, the menu. Stakes: addons/buffer.test.tsx. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const s = vi.hoisted(() => ({ items: null as unknown[] | null, there: "new" as string | null, looks: 0, refreshes: 0, liq: null as unknown, start: null as bigint | null, feeds: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/wallet/ConnectButtonLazy", () => ({ ConnectButton: () => <button type="button">Connect</button> }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => <div data-testid="chart" /> }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: { seatsOnly: true }, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: { tokenMarkets: true }, ctx: null, error: null } }),
  useLeanMarkets: () => ({ refresh: async () => { s.refreshes++; }, look: () => { s.looks++; }, items: s.items ?? undefined, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, account: null, tokenBalance: null, refresh: async () => {} }),
}));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (o) => ({ ...(await o<object>()), readLiquidity: async () => s.liq }));
vi.mock("@/lib/engine/addons/views/start-money", async (o) => ({ ...(await o<object>()), readStart: async () => s.start }));
import LeanTrade, { LOOK_EVERY_MS } from "@/components/lean/app/pages/LeanTrade";
import { OPENING_LATE_MS } from "@/components/lean/app/trade/OpeningTicket";
import { justLaunched, noteLaunched } from "@/lib/engine/addons/launcher/just-launched";
import { Refusal } from "@/components/lean/addons/Refusal";
import { readRefusal } from "@/lib/feeds/refusal";
import * as rules from "@/lib/feeds/rules";
import { LiquidityWithdrawPanel } from "@/components/lean/addons/LiquidityWithdrawPanel";
import { TopBar } from "@/components/lean/shell/TopBar";
import { cycleConnection } from "@/lib/engine/addons/views/batch";
import { feedGiven, listFeeds, requestFeed, resetFeedCache } from "@/lib/feeds/client";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";

const k = () => Keypair.generate().publicKey, U = 1_000_000n, MINT = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm", RULE = { mint: MINT, feed: k().toBase58(), symbol: "WIF", displaySymbol: "WIF", unitExp: -6, tier: "standard" as const, flags: [] };
const launched = (feed: object | null = RULE) => { const market = k(), creator = k(); noteLaunched({ market, record: k(), creator, label: "WIF", asset: null, price: 0n, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, feed: feed as never }); return { market, creator, it: justLaunched().find((x) => x.address.equals(market))! }; };
const wrap = (x: React.ReactNode) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{x}</SWRConfig>;
beforeEach(() => { Object.assign(s, { items: null, looks: 0, refreshes: 0, start: null }); __forgetTypedForTest(); resetFeedCache(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("1. Trade, right after a launch", () => {
  it("the real page at once: name, address, chart, the order box in its place with nothing to press, one line", () => {
    const l = launched(); s.items = [l.it]; render(wrap(<LeanTrade market={l.market.toBase58()} />));
    expect(screen.getByTestId("chart")).toBeTruthy(); expect(document.body.textContent).toContain("WIF"); expect(screen.getByTestId("opening-address").textContent).toContain(l.market.toBase58().slice(0, 4));
    expect((screen.getByTestId("opening-press") as HTMLButtonElement).disabled).toBe(true); expect((screen.getByTestId("opening-amount") as HTMLInputElement).disabled).toBe(true);
    expect(screen.getAllByTestId("lean-trade-opening")).toHaveLength(1); expect(screen.getByTestId("lean-trade-opening").textContent).toBe("Your market is open. Its vault and limits are on their way: you can trade here within a few seconds.");
    expect(document.body.textContent).not.toMatch(/\$0\.00|not trading|closed/i); expect(screen.queryByTestId("lean-index")).toBeNull(); expect(screen.queryByTestId("lean-volume")).toBeNull(); // figures that would go again
  });
  it("after 30 seconds the line says so instead of promising seconds", async () => {
    vi.useFakeTimers(); const l = launched(); s.items = [l.it]; render(wrap(<LeanTrade market={l.market.toBase58()} />)); await act(async () => { await vi.advanceTimersByTimeAsync(OPENING_LATE_MS - 1_000); }); expect(screen.getByTestId("lean-trade-opening").textContent).toContain("within a few seconds");
    await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); expect(OPENING_LATE_MS).toBe(30_000); expect(screen.getByTestId("lean-trade-opening").textContent).toMatch(/^This takes longer than usual\. Your market is on the chain and your money is in its vault/);
  });
  it("waiting never drops the read that is on its way: it asks for a look, not for a new read", async () => {
    vi.useFakeTimers(); const l = launched(); s.items = [l.it]; render(wrap(<LeanTrade market={l.market.toBase58()} />)); await act(async () => { await vi.advanceTimersByTimeAsync(LOOK_EVERY_MS * 3 + 100); }); expect(s.looks).toBe(3); expect(s.refreshes).toBe(0);
  });
  it("what the launch page knows of the token goes with the market: picture, unit and name are there before the first read", () => { expect(launched().it).toMatchObject({ mint: MINT, unitExp: -6, asset: "WIF", opening: true, tier: "standard" }); expect(launched(null).it.mint).toBeUndefined(); });
  it("a feed this page was just given is in the list at once, while the server's list is still the old one", async () => {
    const reply = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { "content-type": "application/json" } }), list = { program: PublicKey.default.toBase58(), set: k().toBase58(), feeds: [] as unknown[] };
    const f = (async (u: RequestInfo | URL, o?: RequestInit) => (o?.method === "POST" ? reply({ ...RULE, status: "created", oiCapUsd: 1000 }) : reply(list))) as typeof fetch;
    expect((await listFeeds(f))!.feeds).toEqual([]); await requestFeed(MINT, f); expect(feedGiven(MINT)).toMatchObject({ mint: MINT, unitExp: -6 }); expect((await listFeeds(f))!.feeds.map((x) => x.mint)).toEqual([MINT]);
  });
  it("the list's accounts are read side by side, not a hundred at a time in a row", async () => {
    let now = 0, most = 0; const c = cycleConnection({ getSlot: async () => 1, getMultipleAccountsInfo: async (keys: PublicKey[]) => { now++; most = Math.max(most, now); await new Promise((r) => setTimeout(r, 5)); now--; return keys.map(() => null); } } as never) as unknown as { prefetch: (keys: PublicKey[]) => Promise<void> };
    await c.prefetch(Array.from({ length: 250 }, k)); expect(most).toBe(3);
  });
});

describe("3. a token that cannot have a market", () => {
  const show = (reasons: string[], o: object = {}) => { cleanup(); render(<Refusal reasons={reasons} testid="r" {...o} />); return screen.getByTestId("r"); };
  it("first that it cannot, in the danger tone, then why", () => {
    const r = show(["A.", "B."]), [first, ...rest] = [...r.querySelectorAll("p")]; expect(first!.textContent).toBe("A market can't be created for this token right now."); expect(first!.className).toContain("text-short"); expect(rest.map((p) => p.textContent)).toEqual(["Reason: A.", "Also: B."]);
    expect(show(["A.", "B."], { first: true }).textContent).toBe("A market can't be created for this token right now.Reason: A.");
  });
  it.each([rules.NOT_YET, rules.NOT_CHECKED, rules.FEE_UNREAD, rules.AGE_UNREAD])("the check did not finish (%s): that is said, never \"can't\"", (why) => {
    const again = vi.fn(), r = show([why], { again }); expect(r.textContent).toContain("We could not check this token. Try again."); expect(r.textContent).not.toMatch(/can't/); fireEvent.click(screen.getByTestId("launch-check-again")); expect(again).toHaveBeenCalledTimes(1);
    expect(readRefusal([why, "This token has no pools."])).toMatchObject({ unfinished: false, reasons: ["This token has no pools."] }); // a real reason counts
  });
});

describe("4. the money a creator started with", () => {
  const CFG = k(), id = CFG.toBase58().slice(0, 6), sent = vi.fn(async () => {});
  const panel = async (capital: bigint, start: bigint | null, o: object = {}) => {
    sent.mockClear(); s.start = start; s.liq = { status: 0, statusName: "Active", recordsOpen: 0n, locked: false, left: 0, by: null, destExists: true, book: { address: k(), capital: capital * U, lockedMm: 0n, pendingPnl: 0n, positions: 0, markets: [] }, ...o };
    render(wrap(<LiquidityWithdrawPanel ctx={{} as never} cfgAddress={CFG} wallet={k()} busy={false} status={null} pressCount={0} results={[]} onDismiss={() => {}} onWithdraw={sent} onEnd={undefined} onSettle={undefined} onNotice={undefined} onCloseLeft={undefined} />)); await screen.findByTestId(`lpw-row-${id}`);
  };
  const type = (v: string) => fireEvent.change(screen.getByTestId(`lpw-amount-${id}`), { target: { value: v } }), press = () => screen.getByTestId(`lpw-submit-${id}`) as HTMLButtonElement;
  it("open: says what stays, Max is what is above it, and more cannot be pressed", async () => {
    await panel(1_300n, 1_000n * U); await waitFor(() => expect(screen.getByTestId(`lpw-start-${id}`).textContent).toContain("You started with $1,000.00. It stays in while the market is open."));
    fireEvent.click(screen.getByTestId(`lpw-full-${id}`)); expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("300.000000"); expect(press().disabled).toBe(false);
    type("300.000001"); expect(press().disabled).toBe(true); expect(document.body.textContent).toContain("Only $300.00 is above what you started with."); type("20"); fireEvent.click(press()); expect(sent.mock.calls[0]![0 as never]).toEqual({ cfgAddress: CFG, amount: 20n * U });
  });
  it("not read: nothing is offered, and that is said", async () => { await panel(1_300n, null); await waitFor(() => expect(screen.getByTestId(`lpw-start-${id}`).textContent).toMatch(/could not be read, so nothing can be taken out right now/)); expect(screen.queryByTestId(`lpw-full-${id}`)).toBeNull(); type("1"); expect(press().disabled).toBe(true); });
  it("the vault lost some of it: nothing is above it", async () => { await panel(700n, 1_000n * U); await waitFor(() => expect(screen.getByTestId(`lpw-start-${id}`).textContent).toContain("$1,000.00")); type("1"); expect(press().disabled).toBe(true); expect(document.body.textContent).toContain("Nothing is above what you started with."); });
  it.each([["winding down", { status: 1 }], ["settled", { status: 2 }], ["closed", { status: null }], ["no price for a day", { unpriced: true }]])("%s: all of it, as before", async (_, o) => { await panel(700n, null, o); expect(screen.queryByTestId(`lpw-start-${id}`)).toBeNull(); fireEvent.click(screen.getByTestId(`lpw-full-${id}`)); expect((screen.getByTestId(`lpw-amount-${id}`) as HTMLInputElement).value).toBe("700.000000"); expect(press().disabled).toBe(false); });
});

describe("6. the menu", () => {
  it.each(["the bar's More", "the phone's sheet"])("%s has no entry for a token address, and shows none", async (where) => {
    render(wrap(<TopBar />)); fireEvent.click(where.startsWith("the bar") ? screen.getByRole("button", { name: /^More/ }) : screen.getByRole("button", { name: "Open menu" }));
    await waitFor(() => expect(document.body.textContent).toMatch(/Developers|Docs|Risk/)); expect(document.body.textContent).not.toMatch(/token address|copy the/i); expect(document.body.innerHTML).not.toMatch(/[1-9A-HJ-NP-Za-km-z]{36,}pump|8PzFWyLpCVEmbZmVJcaRTU5r69XKJx1rd7YGpWvnpump/);
  });
});
