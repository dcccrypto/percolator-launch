// @vitest-environment happy-dom
/**
 * qa-devnet2-1224 B1 + B2: a declined order put the size box back on the start size (0.001 BTC typed, 0.036 in the box a moment later) and a declined partial
 * withdrawal emptied its box, which makes the button "Withdraw all". The next press then did something much bigger than what the person had typed.
 * The real page, order box and money box; only the sending of the seat's desk is stubbed: a typed amount stays until its action went through.
 */
import { __forgetTypedForTest, outcomeOf, useTypedAmount, UNCLEAR_TEXT, type Settle } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, renderHook, screen, within, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n, me = Keypair.generate().publicKey, addr = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const item = {
  address: addr, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: limitsView(fixtureLimits), limitsInput: fixtureLimits,
  riskCfg: PublicKey.default, position: null, nowSlot: 1040n, creator: me, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, asset: "SOL", bySeat: true, status: 0,
  trading: tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }),
} as unknown as MarketItem;
/** the wallet window was closed; or the send came back unknown */
const DECLINED = () => Promise.reject(Object.assign(new Error("User rejected the request."), { name: "WalletSignTransactionError" }));
const h = vi.hoisted(() => ({ flow: vi.fn(), refresh: (async () => {}) as () => Promise<void>, desk: null as unknown }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("./helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("./helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("./helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("./helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", async () => (await import("./helpers/trade-page")).navigation());
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { page } from "./helpers/trade-page";
import { SeatMoney } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

/** the desk of the seat (hooks/lean/addons/useSeat) with its sending stubbed: it tells the box how the press ended, then reads the page again */
const run = async (what: string, arg: unknown, done?: Settle) => { try { await h.flow(what, arg); } catch (e) { done?.(outcomeOf(e)); return false; } done?.("landed"); await h.refresh(); return true; };
const desk = {
  view: { address: addr, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: addr }, account: { equity: 0n, capital: 0n, lockedMargin: 0n, positions: [] } },
  readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [100n * U, 100n * U, 100n * U], capUsd: 10_000_000n * U, minUsd: null }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null,
  trade: (w: unknown, first: { done?: Settle } | undefined, done: Settle) => run("trade", w, (o) => { first?.done?.(o); done(o); }), enter: (amount: bigint, _allow: boolean, done: Settle) => run("deposit", amount, done), leave: (amount: bigint | undefined, done: Settle) => run("withdraw", amount, done),
} as unknown as SeatDesk;
/** the same desk beside a short of 100 SOL: a Long closes it (the size box), a Short adds to it, and its money box adds money and sends what is free */
const closing = { ...desk, view: { ...desk.view!, account: { equity: 20_000n * U, capital: 20_000n * U, lockedMargin: 0n, positions: [{ side: "short", size: 100n * U, notional: 10_000n * U }] } } } as unknown as SeatDesk;
const Money = () => <div data-testid="money-alone"><SeatMoney it={item} d={closing} /></div>;

/** the money box that stands alone, else what is on the page: the trade page has a money line of its own */
const box = (id: string) => { const alone = screen.queryByTestId("money-alone"); return ((alone && within(alone).queryAllByTestId(id)[0]) || screen.getAllByTestId(id)[0]) as HTMLInputElement; };
/** the two boxes an order can be typed in: the amount that opens, and the size that closes */
const ORDERS = [
  { kind: "opening, the amount", d: desk, id: "seat-money", first: "5", second: "7", prep: () => {} },
  { kind: "closing, the size", d: closing, id: "seat-size-input", first: "0.001", second: "0.002", prep: () => tokens() },
];
/** the size a press sent */
const qty = (i = 0) => (h.flow.mock.calls[i][1] as { qty: bigint }).qty;
/** the box starts in dollars: these rows type in tokens */
const tokens = () => fireEvent.click(box("seat-size-unit"));
/** the market on the page, the side chosen and the size in the box */
const market = () => screen.queryByRole("heading", { level: 1 })?.textContent ?? "", side = () => (box("seat-side-short").getAttribute("aria-checked") === "true" ? "Short" : "Long"), ticket = () => [side(), market(), box("seat-money").value];
const press = async (id: string, times: number) => { await waitFor(() => expect(box(id)).toBeEnabled()); fireEvent.click(box(id)); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(times)); await waitFor(() => expect(box(id)).toBeEnabled()); };
beforeEach(() => { h.flow.mockReset(); h.refresh = async () => {}; h.desk = desk; page.wallet = me; page.data = { items: [item] }; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("a typed amount stays until its action went through", () => {
  it.each(ORDERS)("order ($kind): declined = what was typed stays, and the second press sends the same; sent = the box is empty", async ({ d, id, first, prep }) => {
    h.desk = d; render(<LeanTrade market={addr.toBase58()} />); prep();
    fireEvent.change(box(id), { target: { value: first } });
    h.flow.mockImplementation(DECLINED);
    await press("seat-submit", 1);
    expect(box(id).value).toBe(first);
    h.flow.mockResolvedValue({ signature: "s" });
    fireEvent.click(box("seat-submit")); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(2));
    expect(qty(1)).toBe(qty(0));
    if (id === "seat-size-input") expect(qty(0)).toBe(1_000n); else { expect(qty(0)).toBeGreaterThan(49_000n); expect(qty(0)).toBeLessThan(50_000n); }
    await waitFor(() => expect(box(id).value).toBe("")); expect(box("seat-submit")).toBeDisabled();
  });
  it("withdrawal: declined = the amount stays and the button never turns into Send all; sent = empty again", async () => {
    render(<Money />);
    fireEvent.change(box("seat-amount"), { target: { value: "10" } });
    h.flow.mockImplementation(DECLINED);
    await press("seat-withdraw", 1);
    expect(box("seat-amount").value).toBe("10");
    expect(box("seat-withdraw")).toHaveTextContent(/^Send \$10\.00$/);
    h.flow.mockResolvedValue({ signature: "s" });
    await press("seat-withdraw", 2);
    expect(h.flow.mock.calls).toEqual([["withdraw", 10n * U], ["withdraw", 10n * U]]);
    await waitFor(() => expect(box("seat-amount").value).toBe(""));
  });
  it("deposit: declined = the amount stays; sent = empty again", async () => {
    render(<Money />);
    fireEvent.change(box("seat-amount"), { target: { value: "25" } });
    h.flow.mockImplementation(DECLINED);
    await press("seat-deposit", 1);
    expect(box("seat-amount").value).toBe("25");
    h.flow.mockResolvedValue({ signature: "s" });
    fireEvent.click(box("seat-deposit"));
    await waitFor(() => expect(box("seat-amount").value).toBe(""));
  });
});

/** council ui-typed-kept-r1: older ways to the same result */
const type = (id: string, v: string) => fireEvent.change(box(id), { target: { value: v } });
const click = async (id: string, times: number) => { await waitFor(() => expect(box(id)).toBeEnabled()); fireEvent.click(box(id)); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(times)); };
const gate = () => { let open!: () => void; const p = new Promise<void>((r) => { open = r; }); return { p, open }; };
const sent = () => h.flow.mock.calls.map((c) => (c[0] === "trade" ? (c[1] as { qty: bigint }).qty : c[1]));
const SENT = () => h.flow.mockResolvedValue({ signature: "s" }), DECLINE = () => h.flow.mockImplementation(DECLINED);
const pause = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });

describe("only the outcome of the press that used an amount touches it", () => {
  it("withdrawal: 10 landed and the page still refreshes; 20 typed and declined; the refresh ends: still 20, and 20 is what the next press sends", async () => {
    render(<Money />);
    const g = gate(); h.refresh = () => g.p;
    type("seat-amount", "10"); SENT(); await click("seat-withdraw", 1); await pause();
    h.refresh = async () => {};
    type("seat-amount", "20"); DECLINE(); await click("seat-withdraw", 2); await pause();
    await act(async () => { g.open(); await g.p; }); await pause();
    expect(box("seat-amount").value).toBe("20");
    SENT(); await click("seat-withdraw", 3);
    expect(sent()).toEqual([10n * U, 20n * U, 20n * U]);
  });
  it.each(ORDERS)("order ($kind): the same", async ({ d, id, first, second, prep }) => {
    h.desk = d; render(<LeanTrade market={addr.toBase58()} />); await pause(); prep();
    const g = gate(); h.refresh = () => g.p;
    type(id, first); SENT(); await click("seat-submit", 1); await pause();
    type(id, second); DECLINE(); await click("seat-submit", 2); await pause();
    await act(async () => { g.open(); await g.p; }); await pause();
    expect(box(id).value).toBe(second);
    SENT(); await click("seat-submit", 3);
    expect(qty(2)).toBe(qty(1)); expect(qty(1)).toBeGreaterThan(qty(0));
  });
  it("20 typed while the withdrawal of 10 is still in the wallet: it stays when 10 lands", async () => {
    render(<Money />);
    const g = gate(); h.flow.mockImplementation(() => g.p.then(() => ({ signature: "s" })));
    type("seat-amount", "10"); await click("seat-withdraw", 1);
    type("seat-amount", "20"); await act(async () => { g.open(); await g.p; }); await pause();
    expect(box("seat-amount").value).toBe("20");
  });
  it.each([["deposit", "seat-amount", "seat-deposit", "25"], ["withdrawal", "seat-amount", "seat-withdraw", "10"]])("%s landed, the page still refreshes: a second press at once sends nothing", async (_n, input, submit, amount) => {
    render(<Money />);
    const g = gate(); h.refresh = () => g.p;
    type(input, amount); SENT(); await click(submit, 1); await pause();
    expect(box(input).value).toBe("");
    fireEvent.click(box(submit)); await pause();
    expect(sent()).toEqual([BigInt(amount) * U]);
    g.open();
  });
  it.each(ORDERS)("order ($kind) landed: the second half of a double click sends nothing", async ({ d, id, first, prep }) => {
    h.desk = d; render(<LeanTrade market={addr.toBase58()} />); await pause(); prep();
    type(id, first); SENT(); await click("seat-submit", 1); await pause();
    fireEvent.click(box("seat-submit")); await pause();
    expect(h.flow).toHaveBeenCalledTimes(1);
  });
});

it("an order typed in USD landed: the box is still in USD, before and after the rest", async () => {
  h.desk = closing; render(<LeanTrade market={addr.toBase58()} />); await pause();
  type("seat-size-input", "5"); SENT(); await click("seat-submit", 1); await pause();
  expect(box("seat-size-unit").textContent).toMatch(/^USD/); expect(box("seat-submit")).toBeDisabled();
  await pause(800); expect(box("seat-size-unit").textContent).toMatch(/^USD/); expect(box("seat-size-input").value).toBe("");
  type("seat-size-input", "5"); await click("seat-submit", 2);
  expect(sent()[1]).toBe(sent()[0]);
});

describe("after an answer that says the transaction may still land, the next press cannot do it twice by accident", () => {
  const UNKNOWN = () => Promise.reject(new Error("Confirmation timeout (90s) \u2014 tx may still land. Check explorer: abc"));
  it("closing order: the box is empty and the button off; money: the amount stays, because empty there means all", async () => {
    h.desk = closing; render(<><LeanTrade market={addr.toBase58()} /><Money /></>); await pause(); tokens(); h.flow.mockImplementation(UNKNOWN);
    type("seat-size-input", "0.001"); await click("seat-submit", 1); await pause();
    expect(box("seat-size-input").value).toBe(""); expect(box("seat-submit")).toBeDisabled();
    type("seat-amount", "10"); await click("seat-withdraw", 2); await pause();
    expect(box("seat-amount").value).toBe("10"); expect(box("seat-withdraw")).toHaveTextContent(/^Send \$10\.00$/); expect(box("seat-withdraw")).toBeDisabled(); expect(box("seat-deposit")).toBeDisabled();
  });
  it("opening order: the amount that may still be on its way stays, locked, and nothing can be pressed", async () => {
    render(<LeanTrade market={addr.toBase58()} />); await pause(); h.flow.mockImplementation(UNKNOWN);
    type("seat-money", "5"); await click("seat-submit", 1); await pause();
    expect([box("seat-money").value, box("seat-money").readOnly]).toEqual(["5", true]); expect(box("seat-submit")).toBeDisabled();
    expect(box("seat-wait").textContent).toBe(UNCLEAR_TEXT);
    fireEvent.click(box("seat-submit")); await pause(); expect(h.flow).toHaveBeenCalledTimes(1);
  });
  it.each([["refused", "withdraw: explained 501"], ["busy", "429 Too Many Requests"]])("%s: every amount stays", async (_n, message) => {
    for (const o of ORDERS) {
      h.flow.mockReset(); h.desk = o.d; render(<><LeanTrade market={addr.toBase58()} /><Money /></>); await pause(); o.prep(); h.flow.mockImplementation(() => Promise.reject(new Error(message)));
      type(o.id, o.first); await click("seat-submit", 1); await pause();
      type("seat-amount", "10"); await click("seat-withdraw", 2); await pause();
      type("seat-amount", "25"); await click("seat-deposit", 3); await pause();
      expect([o.id, "seat-amount"].map((i) => box(i).value)).toEqual([o.first, "25"]); expect(sent().slice(1)).toEqual([10n * U, 25n * U]);
      cleanup(); __forgetTypedForTest();
    }
  });
});

describe("the page's own reads never change what was typed", () => {
  const other = Keypair.generate().publicKey;
  const withOi = (x: MarketItem, oi: bigint): MarketItem => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, market: { ...x.limitsInput.market, oiLong: oi, oiShort: oi } } : x.limitsInput, limits: limitsView({ ...x.limitsInput!, market: { ...x.limitsInput!.market, oiLong: oi, oiShort: oi } }) });
  const A = withOi(item, 10n * U), B = withOi({ ...item, address: other, label: "B", asset: "BTC" }, 5n * U);
  const show = async (r: ReturnType<typeof render>, items: MarketItem[], ui: React.ReactElement) => { page.data.items = items; await act(async () => { r.rerender(ui); }); await pause(); };
  it("one read without this market, then it is back: size, unit and withdrawal are as typed", async () => {
    h.desk = closing; const ui = () => <><LeanTrade market={addr.toBase58()} /><Money /></>, r = render(ui()); await pause();
    type("seat-size-input", "5"); type("seat-amount", "10"); DECLINE(); await click("seat-submit", 1); await pause();
    await show(r, [], ui()); expect(screen.queryAllByTestId("seat-size-input")).toHaveLength(0);
    await show(r, [A], ui());
    expect([box("seat-size-input").value, box("seat-size-unit").textContent?.slice(0, 3), box("seat-amount").value]).toEqual(["5", "USD", "10"]);
    SENT(); await click("seat-submit", 2);
    expect(sent()[1]).toBe(sent()[0]);
  });
  it("one read without this market, then it is back: the amount of an order is as typed", async () => {
    const ui = () => <LeanTrade market={addr.toBase58()} />, r = render(ui()); await pause();
    type("seat-money", "5"); DECLINE(); await click("seat-submit", 1); await pause();
    await show(r, [], ui()); expect(screen.queryAllByTestId("seat-money")).toHaveLength(0);
    await show(r, [A], ui()); expect(box("seat-money").value).toBe("5");
    SENT(); await click("seat-submit", 2);
    expect(qty(1)).toBe(qty(0));
  });
  it("a person who goes to another market finds their dollars and their side there, and the press sends what the box shows; on the way back too, and nothing is left behind", async () => {
    page.data.items = [A, B];
    const r = render(<LeanTrade market={addr.toBase58()} />); await pause();
    type("seat-money", "5"); fireEvent.click(screen.getByTestId("seat-side-short"));
    await show(r, [A, B], <LeanTrade market={other.toBase58()} />);
    expect([box("seat-money").value, screen.getByTestId("seat-side-short").getAttribute("aria-pressed") ?? screen.getByTestId("seat-side-short").getAttribute("aria-checked")]).toEqual(["5", "true"]);
    await show(r, [A, B], <LeanTrade market={addr.toBase58()} />); expect(box("seat-money").value).toBe("5");
    type("seat-money", ""); await show(r, [A, B], <LeanTrade market={other.toBase58()} />); expect(box("seat-money").value).toBe("");
  });
  it("after a switch the next press is that market's, for the amount on the screen", async () => {
    page.data.items = [A, B];
    const r = render(<LeanTrade market={other.toBase58()} />); await pause();
    type("seat-money", "5"); await show(r, [A, B], <LeanTrade market={addr.toBase58()} />); expect(box("seat-money").value).toBe("5");
    SENT(); await click("seat-submit", 1); const carried = qty(0);
    cleanup(); __forgetTypedForTest(); const r2 = render(<LeanTrade market={addr.toBase58()} />); await pause();
    type("seat-money", "5"); SENT(); await click("seat-submit", 2); expect(qty(1)).toBe(carried); r2.unmount();
  });
  const stale = { ...A, halted: true, funding: { ...A.funding, dtSlots: 100_000n, maxStalenessSlots: 600n } as MarketItem["funding"] };
  it.each([["another market passes it in open interest", [A, withOi(B, 50n * U)]], ["its price goes quiet", [stale, B]], ["it is missing from one read", [B]]] as [string, MarketItem[]][])("/trade without an address, %s: the page never puts another market under a typed size", async (_n, next) => {
    page.data.items = [A, B]; const r = render(<LeanTrade />); await pause();
    expect(market()).toContain("SOL");
    type("seat-money", "5"); DECLINE(); await click("seat-submit", 1); await pause();
    await show(r, next, <LeanTrade />);
    expect(market()).not.toContain("BTC");
    await show(r, [A, B], <LeanTrade />);
    expect([box("seat-money").value, market()]).toEqual(["5", expect.stringContaining("SOL")]);
  });
  it("/trade without an address, a quick size pressed, the order declined, another market passes it in open interest: the next press is still on the same market", async () => {
    page.data.items = [A, B]; const r = render(<LeanTrade />); await pause(); fireEvent.click(box("seat-money-pct-50")); const start = box("seat-submit").textContent;
    DECLINE(); await click("seat-submit", 1); await pause(); await show(r, [A, withOi(B, 50n * U)], <LeanTrade />);
    expect(start).toMatch(/SOL/); expect(box("seat-submit").textContent).toBe(start);
  });
  it("/trade without an address, nothing touched, another market passes it in open interest: the page stays where it is", async () => {
    page.data.items = [A, B]; const r = render(<LeanTrade />); await pause(); const start = market(); expect(start).toMatch(/SOL/);
    await show(r, [A, withOi(B, 50n * U)], <LeanTrade />); expect(market()).toBe(start);
  });
  it("/trade without an address opens on a market that trades now, also when the first one is quiet", async () => {
    page.data.items = [stale, B]; render(<LeanTrade />); await pause();
    expect(market()).toContain("BTC");
  });
});

/** council ui-typed-kept-r2 and the check after it */
const UNKNOWN_END = () => Promise.reject(new Error("Confirmation timeout (90s) \u2014 tx may still land. Check explorer: abc"));
const held = () => { const g = gate(); let how: "landed" | "unknown" | "declined" = "landed"; h.flow.mockImplementation(() => g.p.then(() => (how === "landed" ? { signature: "s" } : how === "unknown" ? UNKNOWN_END() : DECLINED()))); return async (o: typeof how) => { how = o; await act(async () => { g.open(); await g.p; }); await pause(); }; };
describe("while a press is out its box is locked: field, unit, quick sizes and button", () => {
  const LOCK = ["seat-side-long", "seat-side-short", "seat-size-unit", "seat-share-100", "seat-share-50", "seat-share", "seat-submit"];
  it.each([1, 2].flatMap((flips) => (["landed", "unknown", "declined"] as const).map((end) => [flips, end] as const)))("closing order: the unit button pressed %i x meanwhile, then %s", async (flips, end) => {
    h.desk = closing; render(<LeanTrade market={addr.toBase58()} />); await pause(); tokens(); const finish = held();
    type("seat-size-input", "2"); LOCK.forEach((x) => expect(box(x)).toBeEnabled()); await click("seat-submit", 1);
    LOCK.forEach((x) => expect(box(x)).toBeDisabled()); expect(box("seat-size-input").readOnly).toBe(true);
    for (let i = 0; i < flips; i++) fireEvent.click(box("seat-size-unit"));
    await finish(end);
    expect(box("seat-size-input").readOnly).toBe(false); expect(box("seat-size-unit")).toBeEnabled(); expect(box("seat-size-unit").textContent).toMatch(/^SOL/);
    if (end === "declined") { expect(box("seat-size-input").value).toBe("2"); SENT(); await click("seat-submit", 2); expect(sent()).toEqual([2_000_000n, 2_000_000n]); return; }
    expect(box("seat-size-input").value).toBe(""); expect(box("seat-submit")).toBeDisabled();
  });
  it.each(["landed", "unknown", "declined"] as const)("opening order, then %s: side, amount, shares, leverage and button are locked", async (end) => {
    const OPEN = ["seat-side-long", "seat-side-short", "seat-money-pct-100", "seat-money-pct-50", "seat-lever", "seat-submit"];
    render(<LeanTrade market={addr.toBase58()} />); await pause(); const finish = held();
    type("seat-money", "5"); OPEN.forEach((x) => expect(box(x)).toBeEnabled()); await click("seat-submit", 1);
    OPEN.forEach((x) => expect(box(x)).toBeDisabled()); expect(box("seat-money").readOnly).toBe(true);
    await finish(end);
    if (end === "unknown") { expect([box("seat-money").value, box("seat-money").readOnly]).toEqual(["5", true]); expect(box("seat-submit")).toBeDisabled(); return; }
    expect(box("seat-money").readOnly).toBe(false); expect(box("seat-money").value).toBe(end === "landed" ? "" : "5");
  });
  it.each(ORDERS)("$kind: typed meanwhile all the same is never taken away", async ({ d, id, prep }) => {
    h.desk = d; render(<LeanTrade market={addr.toBase58()} />); await pause(); prep(); const finish = held();
    type(id, "2"); await click("seat-submit", 1); type(id, "50"); await finish("landed");
    expect(box(id).value).toBe("50");
  });
  it("withdrawal with an unclear answer: the amount stays, the box says why it is off", async () => {
    render(<Money />); const finish = held(); type("seat-amount", "10"); await click("seat-withdraw", 1); await finish("unknown");
    expect(box("seat-amount").value).toBe("10"); expect(box("seat-withdraw")).toBeDisabled(); expect(box("seat-amount").readOnly).toBe(true);
    expect(box("seat-money-wait").textContent).toBe(UNCLEAR_TEXT); expect(box("seat-deposit")).toBeDisabled();
  });
});
describe("the size shown in USD and back", () => {
  it("is what was typed, to the last digit", async () => {
    h.desk = closing; render(<LeanTrade market={addr.toBase58()} />); await pause(); tokens(); type("seat-size-input", "0.001234");
    fireEvent.click(box("seat-size-unit")); expect(box("seat-size-input").value).toBe("0.12"); fireEvent.click(box("seat-size-unit")); expect(box("seat-size-input").value).toBe("0.001234");
    SENT(); await click("seat-submit", 1); expect(sent()).toEqual([1_234n]);
  });
});

describe("the page is left and opened again after a declined order", () => {
  const other = Keypair.generate().publicKey;
  const withOi = (x: MarketItem, oi: bigint): MarketItem => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, market: { ...x.limitsInput.market, oiLong: oi, oiShort: oi } } : x.limitsInput, limits: limitsView({ ...x.limitsInput!, market: { ...x.limitsInput!.market, oiLong: oi, oiShort: oi } }) });
  const A = withOi(item, 10n * U), B = withOi({ ...item, address: other, label: "B", asset: "BTC" }, 5n * U);
  it("/trade: the same market, side and amount, although another market is first now", async () => {
    page.data.items = [A, B]; const r = render(<LeanTrade />); await pause();
    fireEvent.click(box("seat-side-short")); type("seat-money", "5"); DECLINE(); await click("seat-submit", 1); await pause();
    r.unmount(); page.data.items = [A, withOi(B, 50n * U)]; render(<LeanTrade />); await pause();
    expect(ticket()).toEqual(["Short", expect.stringContaining("SOL"), "5"]);
    SENT(); await click("seat-submit", 2);
    const legs = h.flow.mock.calls.map((c) => { const x = c[1] as { buys: boolean; qty: bigint }; return [x.buys, x.qty]; });
    expect(legs).toEqual([[false, qty(0)], [false, qty(0)]]);
  });
  it("/trade, a quick size pressed: a declined Short comes back on the same market, side and size", async () => {
    page.data.items = [A, B]; const r = render(<LeanTrade />); await pause();
    fireEvent.click(box("seat-side-short")); fireEvent.click(box("seat-money-pct-50")); const was = box("seat-submit").textContent; expect(was).toMatch(/^Short SOL · \$[\d,.]+$/); DECLINE(); await click("seat-submit", 1); await pause();
    r.unmount(); page.data.items = [A, withOi(B, 50n * U)]; render(<LeanTrade />); await pause();
    expect(box("seat-submit").textContent).toBe(was);
  });
  it.each(["back on its market when it is declined", "declined while the other market is on screen"])("a Short is out, another market is looked at, %s: it is still a Short of that size, and so is the next press", async (when) => {
    page.data.items = [A, B]; const finish = held(), r = render(<LeanTrade market={addr.toBase58()} />); await pause();
    fireEvent.click(box("seat-side-short")); type("seat-money", "5"); await click("seat-submit", 1);
    await act(async () => { r.rerender(<LeanTrade market={other.toBase58()} />); }); await pause(); expect([side(), market()]).toEqual(["Long", expect.stringContaining("BTC")]);
    if (when.startsWith("declined")) await finish("declined");
    await act(async () => { r.rerender(<LeanTrade market={addr.toBase58()} />); }); await pause();
    if (!when.startsWith("declined")) await finish("declined");
    expect(ticket()).toEqual(["Short", expect.stringContaining("SOL"), "5"]); SENT(); await click("seat-submit", 2);
    expect(h.flow.mock.calls.map((c) => { const x = c[1] as { buys: boolean; qty: bigint }; return [x.buys, x.qty]; })).toEqual([[false, qty(0)], [false, qty(0)]]);
  });
  it("/trade, a quick size pressed and the unit switched, the order out, the page left, another market passes it, declined: the same market and size", async () => {
    h.desk = closing; page.data.items = [A, B]; const finish = held(), r = render(<LeanTrade />); await pause(); fireEvent.click(box("seat-share-50")); fireEvent.click(box("seat-size-unit")); const was = box("seat-submit").textContent; expect(was).toMatch(/^Close \$[\d,.]+ of your short$/);
    await click("seat-submit", 1); r.unmount(); page.data.items = [A, withOi(B, 50n * U)]; render(<LeanTrade />); await pause(); await finish("declined");
    expect(box("seat-submit").textContent).toBe(was);
  });
  it("another market is on screen when the order ends: its unit and size are left alone, and the first market shows how its order ended", async () => {
    for (const end of ["landed", "unknown"] as const) {
      h.flow.mockReset(); h.desk = closing; page.data.items = [A, B]; const finish = held(), r = render(<LeanTrade market={addr.toBase58()} />); await pause(); tokens(); type("seat-size-input", "0.001");
      await click("seat-submit", 1);
      await act(async () => { r.rerender(<LeanTrade market={other.toBase58()} />); }); await pause(); tokens(); type("seat-size-input", "0.05"); fireEvent.click(box("seat-size-unit")); const usd = box("seat-size-input").value;
      await finish(end);
      expect(box("seat-size-unit").textContent).toMatch(/^USD/); expect(box("seat-size-input").value).toBe(usd);
      type("seat-size-input", "5"); expect([market(), box("seat-submit").textContent]).toEqual([expect.stringContaining("BTC"), expect.stringMatching(/\$5/)]);
      await act(async () => { r.rerender(<LeanTrade market={addr.toBase58()} />); }); await pause();
      expect([box("seat-size-input").value, box("seat-size-unit").textContent?.slice(0, 3)]).toEqual(["", end === "landed" ? "USD" : "SOL"]); // landed: the box starts fresh, which is in dollars; unclear: it is still that press's box
      cleanup(); __forgetTypedForTest();
    }
  });
  it("/trade/<address>: the same side and amount; another market starts Long and empty, and /trade with nothing typed opens the first live market", async () => {
    page.data.items = [A, B]; const r = render(<LeanTrade market={addr.toBase58()} />); await pause();
    fireEvent.click(box("seat-side-short")); type("seat-money", "5"); DECLINE(); await click("seat-submit", 1); await pause();
    r.unmount(); const r2 = render(<LeanTrade market={addr.toBase58()} />); await pause();
    expect(ticket()).toEqual(["Short", expect.stringContaining("SOL"), "5"]);
    r2.unmount(); const r3 = render(<LeanTrade market={other.toBase58()} />); await pause();
    expect([side(), market()]).toEqual(["Long", expect.stringContaining("BTC")]); expect(box("seat-money").value).toBe("");
    r3.unmount(); render(<LeanTrade />); await pause();
    expect([side(), market()]).toEqual(["Long", expect.stringContaining("SOL")]);
  });
});

describe("an answer that comes after an unclear one", () => {
  it("an unclear answer that turns out to have landed empties the box and opens it; one that comes for another amount changes nothing", () => {
    const { result } = renderHook(() => useTypedAmount("late-box", "m", true)); act(() => result.current.type("50")); let end!: Settle; act(() => { end = result.current.sending(); });
    act(() => end("unknown")); expect([result.current.text, result.current.locked, result.current.waiting]).toEqual(["50", true, true]); act(() => end("failed")); expect(result.current.text).toBe("50"); expect(result.current.locked).toBe(true);
    act(() => end("landed")); expect([result.current.text, result.current.locked, result.current.waiting]).toEqual([null, false, false]);
    act(() => result.current.type("70")); act(() => end("landed")); expect(result.current.text).toBe("70");
  });
});
