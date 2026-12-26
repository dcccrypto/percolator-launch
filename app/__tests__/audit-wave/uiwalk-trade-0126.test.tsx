// @vitest-environment happy-dom
/** uiwalk-trade-0126 1 to 6, 8, 9, 10 and uiwalk-words-0126 2. Presentation only: no money rule is tested or changed here. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { Keypair, PublicKey } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
const list = vi.hoisted(() => ({ items: [] as unknown[], failing: false }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: list.items, failing: list.failing, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, quoteDecimals: 6, vault: null, account: null, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatMoney, SeatTicket, badNumber } from "@/components/lean/addons/SeatTicket";
import { SplitLine } from "@/components/lean/app/SplitLine";
import { DeploymentGate } from "@/components/lean/app/ui";
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), at: PublicKey = k(), P = fixtureLimits.market.markPrice;
const item = (o: object = {}) => ({ address: at, label: "RAY", asset: "RAY", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U, maxLevX100: 500n, usersLong: 0n, usersShort: 0n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const seat = (size = 0n) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: at, seq: 3n }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: size ? 100n * U : 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pendingFunding: 0n, market: at }] : [] } });
const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, far: null, stuck: false, under: null,
  trade: async () => true, enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true, end: async () => true, dropFar: () => {}, ...o }) as unknown as SeatDesk;
const ticket = (d: SeatDesk) => <SeatTicket it={item()} d={d} buys setBuys={() => {}} />;
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => { acc.wallet = me; acc.tokenBalance = 5_000n * U; list.items = []; list.failing = false; });
afterEach(() => { cleanup(); __forgetTypedForTest(); window.localStorage.clear(); vi.useRealTimers(); });

describe("1: the parts of a result on a narrow row", () => {
  it("the words may wrap, the figure may not", () => {
    render(<SplitLine p={{ net: -5n * U, priceMove: -U, entryCost: 3n * U, fee: U, funding: null } as never} testid="s" />);
    expect(screen.getByTestId("s-move").className).toContain("whitespace-nowrap");
    expect(screen.getByTestId("s-move").parentElement!.className).not.toContain("whitespace-nowrap");
  });
});

describe("2: the market list's eight columns", () => {
  it("only from the large breakpoint, in the header and in the rows", () => {
    for (const f of ["components/lean/app/markets/SortHeader.tsx", "components/lean/app/shared.tsx"]) expect(readFileSync(f, "utf8"), f).not.toMatch(/md:grid-cols-\[minmax\(170px/);
  });
});

describe("5 and words 2: a list that is on its way, and one that could not be read", () => {
  it("says it is loading at once, and that the network is busy after 2 s", () => {
    vi.useFakeTimers();
    render(<DeploymentGate error={null} ready={false}>x</DeploymentGate>);
    expect(screen.getByRole("status").textContent).toContain("Loading");
    act(() => void vi.advanceTimersByTime(2_000));
    expect(text("lean-loading-slow")).toContain("network is busy");
  });
  it("a failed read is not 'No markets yet'", () => {
    list.failing = true;
    render(<LeanMarkets />);
    expect(text("lean-markets-empty")).toContain("could not be loaded");
    expect(document.body.textContent).not.toContain("No markets yet");
  });
});

describe("6: what stops an order, and what a money press says", () => {
  it("the reason sits between the button and the close buttons", () => {
    render(ticket(desk({ view: seat(10n * U), mayTrade: true })));
    type("seat-size-input", "1");
    const a = screen.getByTestId("seat-submit"), why = screen.getByTestId("seat-stop"), close = screen.getByTestId("seat-close");
    expect(a.compareDocumentPosition(why) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(why.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("the answer of a deposit or withdrawal is told beside the money, once", () => {
    const d = desk({ view: seat(), moneyPress: true, status: { tone: "bad", text: "No." } });
    render(<>{ticket(d)}<SeatMoney d={d} it={item()} statusHere /></>);
    expect(screen.getAllByTestId("seat-status")).toHaveLength(1);
    expect(screen.getByTestId("seat-money-panel").contains(screen.getByTestId("seat-status"))).toBe(true);
  });
  it("an order's answer stays in the ticket", () => {
    const d = desk({ view: seat(), status: { tone: "bad", text: "No." } });
    render(<>{ticket(d)}<SeatMoney d={d} it={item()} statusHere /></>);
    expect(screen.getByTestId("seat-ticket").contains(screen.getByTestId("seat-status"))).toBe(true);
  });
  it("a working Deposit says what it is doing", () => {
    render(<SeatMoney d={desk({ view: seat(), busy: "deposit" })} it={item()} />);
    expect(text("seat-deposit")).toContain("Depositing");
  });
});

describe("8: a box that holds no amount says why", () => {
  it.each([["-10", "digits"], ["1e9", "digits"], ["abc", "digits"], ["1,5", "dot"], ["0.0000001", "6 decimals"]])("%s", (typed, word) => {
    expect(badNumber(typed)).toContain(word);
    render(ticket(desk()));
    type("seat-size-input", typed); type("seat-money", typed);
    expect(text("seat-size-other")).toContain(word);
    expect(text("seat-money-bad")).toContain(word);
    expect((screen.getByTestId("seat-submit") as HTMLButtonElement).disabled).toBe(true);
    cleanup(); __forgetTypedForTest();
    render(<SeatMoney d={desk({ view: seat() })} it={item()} />);
    type("seat-amount", typed);
    expect(text("seat-amount-bad")).toContain(word);
  });
  it("an amount, or nothing, says nothing", () => { for (const t of ["", "5", "0.5", ".5"]) expect(badNumber(t)).toBeNull(); });
  it("$50 typed reads $50 on the button", () => {
    render(ticket(desk({ view: seat(), mayTrade: true })));
    type("seat-size-input", "50");
    expect(text("seat-submit")).toContain("$50.00");
  });
});

describe("10: a wallet that acts like it is on mainnet", () => {
  it("is told so", () => {
    render(ticket(desk({ status: { tone: "bad", text: "Transaction simulation failed: Blockhash not found" } })));
    expect(text("seat-wrong-network")).toContain("Devnet");
  });
  it("any other refusal is not", () => {
    render(ticket(desk({ status: { tone: "bad", text: "This market is full. Try a smaller order." } })));
    expect(screen.queryByTestId("seat-wrong-network")).toBeNull();
  });
});

describe("3, 4, 9: the trade page of a market that is off the list, with the price servers away", () => {
  const off = () => item({ limits: null, mint: undefined, oiLong: 0n, label: `Market ${at.toBase58().slice(0, 4)}…${at.toBase58().slice(-4)}`, asset: undefined, unlisted: true, bySeat: true, position: { side: "long", notional: 100n * U }, funding: { kind: "none" }, creator: k(), nowSlot: 1000n, trading: tradingStateOf({ cfg: { rxLong: k(), rxShort: k(), lpAuth: me }, lpEquity: 1_000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }) });
  it("has a name instead of its address, the close link goes to the ticket, and the bar leaves the size box free", () => {
    const seen: (string | undefined)[] = [];
    vi.stubGlobal("IntersectionObserver", class { constructor(cb: (e: unknown[]) => void, o?: { rootMargin?: string }) { seen.push(o?.rootMargin); this.cb = cb; } cb: (e: unknown[]) => void; observe() { this.cb([{ isIntersecting: false }]); } disconnect() {} unobserve() {} });
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    list.items = [off()];
    render(<LeanTrade market={at.toBase58()} />);
    expect(document.body.textContent).not.toContain(`Market ${at.toBase58().slice(0, 4)}`);
    expect(fireEvent.click(screen.getByTestId("lean-position-manage"))).toBe(false); // handled here: no link to the page it is on
    expect(scrolled).toHaveBeenCalled();
    expect(seen).toContain("0px 0px -170px 0px");
    expect(screen.getByTestId("lean-order-bar").className).toContain("[@media(max-height:499px)]:hidden");
    vi.unstubAllGlobals();
  });
});
