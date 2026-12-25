// @vitest-environment happy-dom
/**
 * qa-devnet2-1224 B1 + B2: a declined order put the size box back on the start size (0.001 BTC typed, 0.036 in the box a moment later) and a declined partial
 * withdrawal emptied its box, which makes the button "Withdraw all". The next press then did something much bigger than what the person had typed.
 * Real hooks, only the sending flows are stubbed: a typed amount stays until its action went through.
 */
import { __forgetTypedForTest, UNCLEAR_TEXT } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n, me = Keypair.generate().publicKey, addr = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const item: MarketItem = {
  address: addr, label: "M", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: PublicKey.default, position: null, nowSlot: 1040n, creator: me, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, asset: "SOL",
  trading: tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } }),
};
/** the wallet window was closed; or the send came back unknown */
const DECLINED = () => Promise.reject(Object.assign(new Error("User rejected the request."), { name: "WalletSignTransactionError" }));
const h = vi.hoisted(() => ({ gain: 0, held: 0, flow: vi.fn(), me: null as unknown as PublicKey, refresh: (async () => {}) as () => Promise<void>, read: (async () => []) as () => Promise<unknown[]>, items: null as unknown }));
h.me = me;
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null })); // it draws on a canvas, which this environment does not have
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => { let w: object | null = null; return { useWalletCompat: () => (w ??= { publicKey: h.me, connected: true, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }; });
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), rcTradeFlow: (_: unknown, a: unknown) => h.flow("trade", a) }));
vi.mock("@/lib/engine/flows", async (orig) => ({ ...(await orig<object>()), withdrawFlow: (_: unknown, a: unknown) => h.flow("withdraw", a), depositFlow: (_: unknown, a: unknown) => h.flow("deposit", a) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), readMarketItems: () => h.read(), visibleItems: () => [] }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => {
  const U = 1_000_000n, adapter = { describeError: () => "" } as never, ctx = {} as never, conn = {} as never, refresh = () => h.refresh();
  const { useLeanActions } = await vi.importActual<typeof import("@/hooks/lean/useLeanEngine")>("@/hooks/lean/useLeanEngine");
  const { useMarketLimits } = await vi.importActual<typeof import("@/hooks/lean/addons/useMarketLimits")>("@/hooks/lean/addons/useMarketLimits");
  const account = { equity: 500n * U, healthState: null, positions: [], totalInitialMargin: 0n, totalMaintenanceMargin: 0n, capital: 500n * U, lockedMargin: 0n };
  return {
    useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
    useLeanMarkets: () => ({ ...useMarketLimits(ctx, h.me), items: h.items as MarketItem[], loaded: true, addonsError: null, error: null }),
    useLeanAccount: () => ({ actions: useLeanActions(adapter, conn, refresh), wallet: h.me, quoteDecimals: 6, vault: null, tokenBalance: 5000n * U, refresh, account: { ...account, equity: account.equity + BigInt(h.gain) * U, bookedFlat: BigInt(h.gain) * U, ...(h.held && { totalInitialMargin: BigInt(h.held) * U, positions: [{ marketId: "SOL" }] }) } }),
    useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  };
});
vi.mock("@/components/lean/app/shared", async (orig) => {
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...(await orig<object>()), HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions") };
});
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { AccountPanel } from "@/components/lean/app/shared";

const box = (id: string) => screen.getAllByTestId(id)[0] as HTMLInputElement;
const press = async (id: string, times: number) => { await waitFor(() => expect(box(id)).toBeEnabled()); fireEvent.click(box(id)); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(times)); await waitFor(() => expect(box(id)).toBeEnabled()); };
beforeEach(() => { h.flow.mockReset(); h.refresh = async () => {}; h.read = async () => []; h.items = [item]; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("a typed amount stays until its action went through", () => {
  it("order: declined = the typed size stays, and the second press sends that size; sent = the box is empty", async () => {
    render(<LeanTrade market={addr.toBase58()} />);
    fireEvent.change(box("lean-size-input"), { target: { value: "0.001" } });
    h.flow.mockImplementation(DECLINED);
    await press("lean-open-submit", 1);
    expect(box("lean-size-input").value).toBe("0.001");
    h.flow.mockResolvedValue({ signature: "s" });
    fireEvent.click(box("lean-open-submit")); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(2));
    expect(h.flow.mock.calls.map((c) => (c[1] as { qty: bigint }).qty)).toEqual([1_000n, 1_000n]);
    await waitFor(() => expect(box("lean-size-input").value).toBe("")); expect(box("lean-open-submit")).toBeDisabled();
  });
  it("withdrawal: declined = the amount stays and the button never turns into Withdraw all; sent = empty again", async () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "10" } });
    h.flow.mockImplementation(DECLINED);
    await press("lean-withdraw-submit", 1);
    expect(box("lean-withdraw-input").value).toBe("10");
    expect(box("lean-withdraw-submit")).toHaveTextContent(/^Withdraw$/);
    h.flow.mockResolvedValue({ signature: "s" });
    await press("lean-withdraw-submit", 2);
    expect(h.flow.mock.calls).toEqual([["withdraw", 10n * U], ["withdraw", 10n * U]]);
    await waitFor(() => expect(box("lean-withdraw-input").value).toBe(""));
  });
  it("an order above what the collateral can open: said before the press; the button stays on (an order that closes a position the page has not seen yet must go through)", () => {
    render(<LeanTrade market={addr.toBase58()} />);
    fireEvent.click(box("lean-size-max"));
    expect(screen.queryByTestId("lean-ticket-too-big")).toBeNull(); // the max itself is fine
    const max = Number(box("lean-size-input").value);
    fireEvent.change(box("lean-size-input"), { target: { value: (max * 1.005).toFixed(6) } });
    expect(screen.queryByTestId("lean-ticket-too-big")).toBeNull(); // within the slack
    fireEvent.change(box("lean-size-input"), { target: { value: (max * 1.5).toFixed(6) } });
    expect(screen.getByTestId("lean-ticket-too-big").textContent).toMatch(/^The most you can open now is about [\d.]+ SOL\.$/);
    expect(box("lean-open-submit")).toBeEnabled();
  });
  it("a gain that is not paid out yet counts: the amount it names is the one the button takes", () => {
    h.gain = 80;
    try {
      render(<AccountPanel />); fireEvent.change(box("lean-withdraw-input"), { target: { value: "550" } }); expect(box("lean-withdraw-submit")).toBeEnabled(); expect(screen.queryByTestId("lean-withdraw-over")).toBeNull();
      fireEvent.change(box("lean-withdraw-input"), { target: { value: "600" } }); expect(box("lean-withdraw-submit")).toBeDisabled(); expect(screen.getByTestId("lean-withdraw-over").textContent).toBe("You can withdraw up to $580.00.");
    } finally { h.gain = 0; }
  });
  it("with a position open it names what its margin leaves free, and never counts a gain that is not booked; the button stays on for a late read", () => {
    h.held = 400; h.gain = 0; try {
      render(<AccountPanel />); fireEvent.change(box("lean-withdraw-input"), { target: { value: "100" } }); expect(screen.queryByTestId("lean-withdraw-over")).toBeNull();
      fireEvent.change(box("lean-withdraw-input"), { target: { value: "101" } }); expect(screen.getByTestId("lean-withdraw-over").textContent).toBe("About $100.00 can leave now. Your open positions keep the rest."); expect(box("lean-withdraw-submit")).toBeEnabled();
    } finally { h.held = 0; }
  });
  it("withdrawal above what the account holds: said before the press; Withdraw all stays", () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "999999" } });
    expect(screen.getByTestId("lean-withdraw-over").textContent).toBe("You can withdraw up to $500.00.");
    expect(box("lean-withdraw-submit")).toBeDisabled();
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "500" } });
    expect(box("lean-withdraw-submit")).toBeEnabled();
    fireEvent.change(box("lean-withdraw-input"), { target: { value: "" } });
    expect(box("lean-withdraw-submit")).toHaveTextContent("Withdraw all");
    expect(box("lean-withdraw-submit")).toBeEnabled();
  });
  it("deposit above the wallet's balance: said before the press, and the button is off", () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-deposit-input"), { target: { value: "999999999" } });
    expect(screen.getByTestId("lean-deposit-short").textContent).toMatch(/^You only have \$[\d,.]+ in your wallet\.$/);
    expect(box("lean-deposit-submit")).toBeDisabled();
    fireEvent.change(box("lean-deposit-input"), { target: { value: "25" } });
    expect(screen.queryByTestId("lean-deposit-short")).toBeNull();
    expect(box("lean-deposit-submit")).toBeEnabled();
  });
  it("deposit: declined = the amount stays; sent = empty again", async () => {
    render(<AccountPanel />);
    fireEvent.change(box("lean-deposit-input"), { target: { value: "25" } });
    h.flow.mockImplementation(DECLINED);
    await press("lean-deposit-submit", 1);
    expect(box("lean-deposit-input").value).toBe("25");
    h.flow.mockResolvedValue({ signature: "s" });
    fireEvent.click(box("lean-deposit-submit"));
    await waitFor(() => expect(box("lean-deposit-input").value).toBe(""));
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
    render(<AccountPanel />);
    const g = gate(); h.refresh = () => g.p;
    type("lean-withdraw-input", "10"); SENT(); await click("lean-withdraw-submit", 1); await pause();
    h.refresh = async () => {};
    type("lean-withdraw-input", "20"); DECLINE(); await click("lean-withdraw-submit", 2); await pause();
    await act(async () => { g.open(); await g.p; }); await pause();
    expect(box("lean-withdraw-input").value).toBe("20");
    SENT(); await click("lean-withdraw-submit", 3);
    expect(sent()).toEqual([10n * U, 20n * U, 20n * U]);
  });
  it("order: the same", async () => {
    render(<LeanTrade market={addr.toBase58()} />); await pause();
    const g = gate(); h.read = async () => { await g.p; return []; };
    type("lean-size-input", "0.001"); SENT(); await click("lean-open-submit", 1); await pause();
    type("lean-size-input", "0.002"); DECLINE(); await click("lean-open-submit", 2); await pause();
    await act(async () => { g.open(); await g.p; }); await pause();
    expect(box("lean-size-input").value).toBe("0.002");
    SENT(); await click("lean-open-submit", 3);
    expect(sent()).toEqual([1_000n, 2_000n, 2_000n]);
  });
  it("20 typed while the withdrawal of 10 is still in the wallet: it stays when 10 lands", async () => {
    render(<AccountPanel />);
    const g = gate(); h.flow.mockImplementation(() => g.p.then(() => ({ signature: "s" })));
    type("lean-withdraw-input", "10"); await click("lean-withdraw-submit", 1);
    type("lean-withdraw-input", "20"); await act(async () => { g.open(); await g.p; }); await pause();
    expect(box("lean-withdraw-input").value).toBe("20");
  });
  it.each([["deposit", "lean-deposit-input", "lean-deposit-submit", "25"], ["withdrawal", "lean-withdraw-input", "lean-withdraw-submit", "10"]])("%s landed, the page still refreshes: a second press at once sends nothing", async (_n, input, submit, amount) => {
    render(<AccountPanel />);
    const g = gate(); h.refresh = () => g.p;
    type(input, amount); SENT(); await click(submit, 1); await pause();
    expect(box(input).value).toBe("");
    fireEvent.click(box(submit)); await pause();
    expect(sent()).toEqual([BigInt(amount) * U]);
    g.open();
  });
  it("order landed: the second half of a double click does not send the start size", async () => {
    render(<LeanTrade market={addr.toBase58()} />); await pause();
    type("lean-size-input", "0.001"); SENT(); await click("lean-open-submit", 1); await pause();
    fireEvent.click(box("lean-open-submit")); await pause();
    expect(sent()).toEqual([1_000n]);
  });
});

it("an order typed in USD landed: the box is still in USD, before and after the rest", async () => {
  render(<LeanTrade market={addr.toBase58()} />); await pause();
  fireEvent.click(box("lean-size-unit")); type("lean-size-input", "5"); SENT(); await click("lean-open-submit", 1); await pause();
  expect(box("lean-size-unit").textContent).toMatch(/^USD/); expect(box("lean-open-submit")).toBeDisabled();
  await pause(800); expect(box("lean-size-unit").textContent).toMatch(/^USD/); expect(box("lean-size-input").value).toBe("");
  type("lean-size-input", "5"); await click("lean-open-submit", 2);
  expect(sent()[1]).toBe(sent()[0]);
});

describe("after an answer that says the transaction may still land, the next press cannot do it twice by accident", () => {
  const UNKNOWN = () => Promise.reject(new Error("Confirmation timeout (90s) \u2014 tx may still land. Check explorer: abc"));
  it("order and deposit: the box is empty and the button off; withdrawal: the amount stays, because empty there means all", async () => {
    render(<LeanTrade market={addr.toBase58()} />); await pause(); h.flow.mockImplementation(UNKNOWN);
    type("lean-size-input", "0.001"); await click("lean-open-submit", 1); await pause();
    expect(box("lean-size-input").value).toBe(""); expect(box("lean-open-submit")).toBeDisabled();
    type("lean-deposit-input", "25"); await click("lean-deposit-submit", 2); await pause();
    expect(box("lean-deposit-input").value).toBe(""); expect(box("lean-deposit-submit")).toBeDisabled();
    type("lean-withdraw-input", "10"); await click("lean-withdraw-submit", 3); await pause();
    expect(box("lean-withdraw-input").value).toBe("10"); expect(box("lean-withdraw-submit")).toHaveTextContent(/^Withdraw$/);
  });
  it.each([["refused", "withdraw: explained 501"], ["busy", "429 Too Many Requests"]])("%s: every amount stays", async (_n, message) => {
    render(<LeanTrade market={addr.toBase58()} />); await pause(); h.flow.mockImplementation(() => Promise.reject(new Error(message)));
    type("lean-size-input", "0.001"); await click("lean-open-submit", 1); await pause();
    type("lean-withdraw-input", "10"); await click("lean-withdraw-submit", 2); await pause();
    type("lean-deposit-input", "25"); await click("lean-deposit-submit", 3); await pause();
    expect(["lean-size-input", "lean-withdraw-input", "lean-deposit-input"].map((i) => box(i).value)).toEqual(["0.001", "10", "25"]);
  });
});

describe("the page's own reads never change what was typed", () => {
  const other = Keypair.generate().publicKey;
  const withOi = (x: MarketItem, oi: bigint): MarketItem => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, market: { ...x.limitsInput.market, oiLong: oi, oiShort: oi } } : x.limitsInput });
  const A = withOi(item, 10n * U), B = withOi({ ...item, address: other, label: "B", asset: "BTC" }, 5n * U);
  const show = async (r: ReturnType<typeof render>, items: MarketItem[], ui: React.ReactElement) => { h.items = items; await act(async () => { r.rerender(ui); }); await pause(); };
  it("one read without this market, then it is back: size, unit and withdrawal are as typed", async () => {
    const ui = () => <LeanTrade market={addr.toBase58()} />, r = render(ui()); await pause();
    fireEvent.click(box("lean-size-unit")); type("lean-size-input", "5"); type("lean-withdraw-input", "10"); DECLINE(); await click("lean-open-submit", 1); await pause();
    await show(r, [], ui()); expect(screen.queryAllByTestId("lean-size-input")).toHaveLength(0);
    await show(r, [A], ui());
    expect([box("lean-size-input").value, box("lean-size-unit").textContent?.slice(0, 3), box("lean-withdraw-input").value]).toEqual(["5", "USD", "10"]);
    SENT(); await click("lean-open-submit", 2);
    expect(sent()[1]).toBe(sent()[0]);
  });
  it("a real change of market starts at the start size, there and on the way back", async () => {
    // the start size is worked out from each market's own limits, so each market is compared with itself
    h.items = [A, B];
    const start = async (m: PublicKey) => { const x = render(<LeanTrade market={m.toBase58()} />); await pause(); const v = box("lean-size-input").value; x.unmount(); __forgetTypedForTest(); return v; };
    const startA = await start(addr), startB = await start(other);
    const r = render(<LeanTrade market={addr.toBase58()} />); await pause();
    type("lean-size-input", "0.001");
    await show(r, [A, B], <LeanTrade market={other.toBase58()} />); expect(box("lean-size-input").value).toBe(startB);
    await show(r, [A, B], <LeanTrade market={addr.toBase58()} />); expect(box("lean-size-input").value).toBe(startA);
  });
  const stale = { ...A, halted: true, funding: { ...A.funding, dtSlots: 100_000n, maxStalenessSlots: 600n } as MarketItem["funding"] };
  it.each([["another market passes it in open interest", [A, withOi(B, 50n * U)]], ["its price goes quiet", [stale, B]], ["it is missing from one read", [B]]] as [string, MarketItem[]][])("/trade without an address, %s: the page never puts another market under a typed size", async (_n, next) => {
    h.items = [A, B]; const r = render(<LeanTrade />); await pause();
    expect(box("lean-open-submit").textContent).toContain("SOL");
    type("lean-size-input", "0.001"); DECLINE(); await click("lean-open-submit", 1); await pause();
    await show(r, next, <LeanTrade />);
    expect(screen.queryAllByTestId("lean-open-submit").every((b) => !b.textContent?.includes("BTC"))).toBe(true);
    await show(r, [A, B], <LeanTrade />);
    expect([box("lean-size-input").value, box("lean-open-submit").textContent]).toEqual(["0.001", expect.stringContaining("SOL")]);
  });
  it("/trade without an address, a quick size pressed, the order declined, another market passes it in open interest: the next press is still on the same market", async () => {
    h.items = [A, B]; const r = render(<LeanTrade />); await pause(); fireEvent.click(box("lean-size-pct-50")); const start = box("lean-open-submit").textContent;
    DECLINE(); await click("lean-open-submit", 1); await pause(); await show(r, [A, withOi(B, 50n * U)], <LeanTrade />);
    expect(start).toMatch(/SOL/); expect(box("lean-open-submit").textContent).toBe(start);
  });
  it("/trade without an address, nothing touched, another market passes it in open interest: the page stays where it is", async () => {
    h.items = [A, B]; const r = render(<LeanTrade />); await pause(); const start = box("lean-open-submit").textContent; expect(start).toMatch(/SOL/);
    await show(r, [A, withOi(B, 50n * U)], <LeanTrade />); expect(box("lean-open-submit").textContent).toBe(start);
  });
  it("/trade without an address opens on a market that trades now, also when the first one is quiet", async () => {
    h.items = [stale, B]; render(<LeanTrade />); await pause();
    expect(box("lean-open-submit").textContent).toContain("BTC");
  });
});

/** council ui-typed-kept-r2 and the check after it */
const UNKNOWN_END = () => Promise.reject(new Error("Confirmation timeout (90s) \u2014 tx may still land. Check explorer: abc"));
const held = () => { const g = gate(); let how: "landed" | "unknown" | "declined" = "landed"; h.flow.mockImplementation(() => g.p.then(() => (how === "landed" ? { signature: "s" } : how === "unknown" ? UNKNOWN_END() : DECLINED()))); return async (o: typeof how) => { how = o; await act(async () => { g.open(); await g.p; }); await pause(); }; };
describe("while a press is out its box is locked: field, unit, quick sizes and button", () => {
  const LOCK = ["lean-side-long", "lean-side-short", "lean-size-unit", "lean-size-max", "lean-size-pct-50", "lean-leverage-slider", "lean-open-submit"];
  it.each([1, 2].flatMap((flips) => (["landed", "unknown", "declined"] as const).map((end) => [flips, end] as const)))("order: the unit button pressed %i x meanwhile, then %s", async (flips, end) => {
    render(<LeanTrade market={addr.toBase58()} />); await pause(); const start = box("lean-size-input").value, finish = held();
    type("lean-size-input", "2"); LOCK.forEach((x) => expect(box(x)).toBeEnabled()); await click("lean-open-submit", 1);
    LOCK.forEach((x) => expect(box(x)).toBeDisabled()); expect(box("lean-size-input").readOnly).toBe(true);
    for (let i = 0; i < flips; i++) fireEvent.click(box("lean-size-unit"));
    await finish(end);
    expect(box("lean-size-input").readOnly).toBe(false); expect(box("lean-size-unit")).toBeEnabled(); expect(box("lean-size-unit").textContent).toMatch(/^SOL/);
    if (end === "declined") { expect(box("lean-size-input").value).toBe("2"); SENT(); await click("lean-open-submit", 2); expect(sent()).toEqual([2_000_000n, 2_000_000n]); return; }
    expect(box("lean-size-input").value).toBe(end === "landed" ? start : ""); expect(box("lean-open-submit")).toBeDisabled();
  });
  it("an amount typed meanwhile all the same is never taken away", async () => {
    render(<LeanTrade market={addr.toBase58()} />); await pause(); const finish = held();
    type("lean-size-input", "2"); await click("lean-open-submit", 1); type("lean-size-input", "50"); await finish("landed");
    expect(box("lean-size-input").value).toBe("50");
  });
  it("withdrawal with an unclear answer: the amount stays, the box says why it is off", async () => {
    render(<AccountPanel />); const finish = held(); type("lean-withdraw-input", "10"); await click("lean-withdraw-submit", 1); await finish("unknown");
    expect(box("lean-withdraw-input").value).toBe("10"); expect(box("lean-withdraw-submit")).toBeDisabled(); expect(box("lean-withdraw-input").readOnly).toBe(true);
    expect(box("lean-withdraw-wait").textContent).toBe(UNCLEAR_TEXT); expect(box("lean-deposit-input").readOnly).toBe(false);
  });
  it("a second press while another one is out is told 'failed', and does not open the lock of the first", async () => {
    render(<><LeanTrade market={addr.toBase58()} /><AccountPanel /></>); await pause(); const finish = held();
    type("lean-size-input", "2"); const b = box("lean-open-submit"); await waitFor(() => expect(b).toBeEnabled());
    act(() => { b.click(); b.click(); b.click(); }); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(1));
    expect(box("lean-size-input").readOnly).toBe(true); await finish("landed"); expect(h.flow).toHaveBeenCalledTimes(1);
  });
});
describe("the size shown in USD and back", () => {
  it("is what was typed, to the last digit", async () => {
    render(<LeanTrade market={addr.toBase58()} />); await pause(); type("lean-size-input", "0.001234");
    fireEvent.click(box("lean-size-unit")); expect(box("lean-size-input").value).toBe("0.12"); fireEvent.click(box("lean-size-unit")); expect(box("lean-size-input").value).toBe("0.001234");
    SENT(); await click("lean-open-submit", 1); expect(sent()).toEqual([1_234n]);
  });
});

describe("the page is left and opened again after a declined order", () => {
  const other = Keypair.generate().publicKey;
  const withOi = (x: MarketItem, oi: bigint): MarketItem => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, market: { ...x.limitsInput.market, oiLong: oi, oiShort: oi } } : x.limitsInput });
  const A = withOi(item, 10n * U), B = withOi({ ...item, address: other, label: "B", asset: "BTC" }, 5n * U);
  it("/trade: the same market, side and size, although another market is first now", async () => {
    h.items = [A, B]; const r = render(<LeanTrade />); await pause();
    fireEvent.click(box("lean-side-short")); type("lean-size-input", "0.001"); DECLINE(); await click("lean-open-submit", 1); await pause();
    r.unmount(); h.items = [A, withOi(B, 50n * U)]; render(<LeanTrade />); await pause();
    expect(box("lean-open-submit").textContent).toMatch(/Short 0\.001 SOL/);
    SENT(); await click("lean-open-submit", 2);
    const legs = h.flow.mock.calls.map((c) => { const x = c[1] as { buys: boolean; qty: bigint }; return [x.buys, x.qty]; });
    expect(legs).toEqual([[false, 1_000n], [false, 1_000n]]);
  });
  it("/trade, a quick size pressed: a declined Short comes back on the same market, side and size", async () => {
    h.items = [A, B]; const r = render(<LeanTrade />); await pause();
    fireEvent.click(box("lean-side-short")); fireEvent.click(box("lean-size-pct-50")); const was = box("lean-open-submit").textContent; expect(was).toMatch(/^Short .* SOL/); DECLINE(); await click("lean-open-submit", 1); await pause();
    r.unmount(); h.items = [A, withOi(B, 50n * U)]; render(<LeanTrade />); await pause();
    expect(box("lean-open-submit").textContent).toBe(was);
  });
  it.each(["back on its market when it is declined", "declined while the other market is on screen"])("a Short is out, another market is looked at, %s: it is still a Short of that size, and so is the next press", async (when) => {
    h.items = [A, B]; const finish = held(), r = render(<LeanTrade market={addr.toBase58()} />); await pause();
    fireEvent.click(box("lean-side-short")); type("lean-size-input", "0.001"); await click("lean-open-submit", 1);
    await act(async () => { r.rerender(<LeanTrade market={other.toBase58()} />); }); await pause(); expect(box("lean-open-submit").textContent).toMatch(/^Long .* BTC/);
    if (when.startsWith("declined")) await finish("declined");
    await act(async () => { r.rerender(<LeanTrade market={addr.toBase58()} />); }); await pause();
    if (!when.startsWith("declined")) await finish("declined");
    expect(box("lean-open-submit").textContent).toMatch(/^Short 0\.001 SOL/); SENT(); await click("lean-open-submit", 2);
    expect(h.flow.mock.calls.map((c) => { const x = c[1] as { buys: boolean; qty: bigint }; return [x.buys, x.qty]; })).toEqual([[false, 1_000n], [false, 1_000n]]);
  });
  it("/trade, a quick size pressed and the unit switched, the order out, the page left, another market passes it, declined: the same market and size", async () => {
    h.items = [A, B]; const finish = held(), r = render(<LeanTrade />); await pause(); fireEvent.click(box("lean-size-pct-50")); fireEvent.click(box("lean-size-unit")); const was = box("lean-open-submit").textContent; expect(was).toMatch(/SOL/);
    await click("lean-open-submit", 1); r.unmount(); h.items = [A, withOi(B, 50n * U)]; render(<LeanTrade />); await pause(); await finish("declined");
    expect(box("lean-open-submit").textContent).toBe(was);
  });
  it("another market is on screen when the order ends: its unit and size are left alone, and the first market shows how its order ended", async () => {
    for (const end of ["landed", "unknown"] as const) {
      h.flow.mockReset(); h.items = [A, B]; const finish = held(), r = render(<LeanTrade market={addr.toBase58()} />); await pause(); type("lean-size-input", "0.001");
      await click("lean-open-submit", 1);
      await act(async () => { r.rerender(<LeanTrade market={other.toBase58()} />); }); await pause(); type("lean-size-input", "0.05"); fireEvent.click(box("lean-size-unit")); const usd = box("lean-size-input").value;
      await finish(end);
      expect(box("lean-size-unit").textContent).toMatch(/^USD/); expect(box("lean-size-input").value).toBe(usd);
      type("lean-size-input", "5"); expect(box("lean-open-submit").textContent).toMatch(/0\.05 BTC/);
      await act(async () => { r.rerender(<LeanTrade market={addr.toBase58()} />); }); await pause();
      expect([box("lean-size-input").value, box("lean-size-unit").textContent?.slice(0, 3)]).toEqual(["", "SOL"]);
      cleanup(); __forgetTypedForTest();
    }
  });
  it("/trade/<address>: the same side and size; another market starts Long at its start size, and /trade with nothing typed opens the first live market", async () => {
    h.items = [A, B]; const r = render(<LeanTrade market={addr.toBase58()} />); await pause();
    fireEvent.click(box("lean-side-short")); type("lean-size-input", "0.001"); DECLINE(); await click("lean-open-submit", 1); await pause();
    r.unmount(); const r2 = render(<LeanTrade market={addr.toBase58()} />); await pause();
    expect(box("lean-open-submit").textContent).toMatch(/Short 0\.001 SOL/);
    r2.unmount(); const r3 = render(<LeanTrade market={other.toBase58()} />); await pause();
    expect(box("lean-open-submit").textContent).toMatch(/^Long .* BTC/); expect(box("lean-size-input").value).not.toBe("0.001");
    r3.unmount(); render(<LeanTrade />); await pause();
    expect(box("lean-open-submit").textContent).toMatch(/^Long .* SOL/);
  });
});
