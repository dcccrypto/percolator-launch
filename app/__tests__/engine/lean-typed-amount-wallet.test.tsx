// @vitest-environment happy-dom
/** council ui-typed-kept-r3 F1 and F2: the wallet is changed after a declined press, or a side is chosen while no market trades. What is on screen is what the next press sends. */
import { __forgetTypedForTest, outcomeOf, type Settle, useTypedAmount, useTypedOwner } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, renderHook, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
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
/** the money box of a seat with a position: the one that adds money and sends an amount */
const held = { ...desk, view: { ...desk.view!, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [{ side: "long", size: 1n * U, notional: 100n * U }] } } } as unknown as SeatDesk;
const Money = () => <SeatMoney it={item} d={held} />;

const box = (id: string) => screen.getAllByTestId(id)[0] as HTMLInputElement;
beforeEach(() => { h.flow.mockReset(); h.refresh = async () => {}; h.desk = desk; page.data = { items: [item] }; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

const one = me, two = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
const market = () => screen.queryByRole("heading", { level: 1 })?.textContent ?? "", side = () => (box("seat-side-short").getAttribute("aria-checked") === "true" ? "Short" : "Long");
const type = (id: string, v: string) => fireEvent.change(box(id), { target: { value: v } }), pause = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (id: string, times: number) => { await waitFor(() => expect(box(id)).toBeEnabled()); fireEvent.click(box(id)); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(times)); await pause(); };
const sent = () => h.flow.mock.calls.map((c) => { const x = c[1] as { buys: boolean; qty: bigint } | bigint | undefined; return c[0] === "trade" ? `${(x as { buys: boolean }).buys ? "Long" : "Short"} ${(x as { qty: bigint }).qty}` : `${c[0]} ${x === undefined ? "everything" : x}`; });
/** what a Short with $5 at 1x sends: $5 less the fee and the distance of the fill, at $100 a SOL */
const SHORT = expect.stringMatching(/^Short 49\d{3}$/);
const Root = ({ children }: { children: React.ReactNode }) => <>{children}</>;
const withOi = (x: MarketItem, oi: bigint): MarketItem => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, market: { ...x.limitsInput.market, oiLong: oi, oiShort: oi } } : x.limitsInput, limits: limitsView({ ...x.limitsInput!, market: { ...x.limitsInput!.market, oiLong: oi, oiShort: oi } }) });
const A = withOi(item, 10n * U), B = withOi({ ...item, address: other, label: "B", asset: "BTC" }, 5n * U);
const quiet = (x: MarketItem) => ({ ...x, halted: true, funding: { ...x.funding, dtSlots: 100_000n, maxStalenessSlots: 600n } as MarketItem["funding"] });
beforeEach(() => { page.wallet = one; h.flow.mockImplementation(DECLINED); });

describe("another wallet after a declined press", () => {
  const Ui = { withdraw: () => <Root><Money /></Root>, trade: () => <Root><LeanTrade market={addr.toBase58()} /></Root> };
  const to = async (r: ReturnType<typeof render>, ui: () => React.ReactElement, how: string) => { if (how === "after a disconnect") { page.wallet = null; await act(async () => { r.rerender(ui()); }); await pause(); } page.wallet = two; await act(async () => { r.rerender(ui()); }); await pause(); };
  for (const how of ["directly", "after a disconnect"]) {
    it(`withdraw 10 declined, wallet changed ${how}: the next press takes out 10, not everything`, async () => {
      const r = render(Ui.withdraw()); await pause(); type("seat-amount", "10"); await click("seat-withdraw", 1); await to(r, Ui.withdraw, how);
      expect([box("seat-amount").value, box("seat-withdraw").textContent]).toEqual(["10", "Send $10.00"]); await click("seat-withdraw", 2); expect(sent()).toEqual(["withdraw 10000000", "withdraw 10000000"]);
    });
    it(`Short of $5 declined, wallet changed ${how}: the next press is the same Short`, async () => {
      const r = render(Ui.trade()); await pause(); fireEvent.click(box("seat-side-short")); type("seat-money", "5"); await click("seat-submit", 1); await to(r, Ui.trade, how);
      expect(box("seat-money").value).toBe("5"); await click("seat-submit", 2); expect(sent()).toEqual([SHORT, SHORT]);
    });
  }
  it("withdraw 10 typed, not pressed, wallet changed directly: 10", async () => { const r = render(Ui.withdraw()); await pause(); type("seat-amount", "10"); await to(r, Ui.withdraw, "directly"); await click("seat-withdraw", 1); expect(sent()).toEqual(["withdraw 10000000"]); });
  it("disconnected, Short of $5 typed, another wallet connected: that Short", async () => {
    const r = render(Ui.trade()); await pause(); page.wallet = null; await act(async () => { r.rerender(Ui.trade()); }); await pause();
    fireEvent.click(box("seat-side-short")); type("seat-money", "5"); page.wallet = two; await act(async () => { r.rerender(Ui.trade()); }); await pause(); await click("seat-submit", 1); expect(sent()).toEqual([SHORT]);
  });
});
it("a deposit of 50 is declined; the wallet is disconnected or changed, and comes back: 50", async () => {
  const r = render(<Money />), go = async (w: PublicKey | null) => { page.wallet = w; await act(async () => { r.rerender(<Money />); }); await pause(); };
  await pause(); type("seat-amount", "50"); await click("seat-deposit", 1);
  for (const away of [null, two]) { await go(away); await go(one); expect(box("seat-amount").value).toBe("50"); }
});
describe("/trade while no market has a price", () => {
  const Ui = () => <Root><LeanTrade /></Root>;
  it("a side is chosen, nothing typed, another market trades first: the page stays on the market the side was chosen for", async () => {
    page.data.items = [quiet(A), quiet(B)]; const r = render(Ui()); await pause(); fireEvent.click(box("seat-side-short")); expect([side(), market()]).toEqual(["Short", expect.stringContaining("SOL")]);
    page.data.items = [quiet(A), B]; await act(async () => { r.rerender(Ui()); }); await pause(); expect([side(), market()]).toEqual(["Short", expect.stringContaining("SOL")]);
  });
  it("untouched: it goes to the market that trades first", async () => {
    page.data.items = [quiet(A), quiet(B)]; const r = render(Ui()); await pause(); page.data.items = [quiet(A), B]; await act(async () => { r.rerender(Ui()); }); await pause(); expect([side(), market()]).toEqual(["Long", expect.stringContaining("BTC")]);
  });
});
/** the answer to a press comes while another wallet, or none, is connected */
describe("the wallet is changed while a press is out", () => {
  const ui = { acct: () => <Money />, trade: () => <LeanTrade market={addr.toBase58()} /> };
  const later = () => { let ok!: () => void, no!: (e: Error) => void; const p = new Promise<void>((a, b) => { ok = a; no = b; }); h.flow.mockImplementationOnce(() => p); const end = async (f: () => void) => { await act(async () => f()); await pause(); }; return { land: () => end(ok), unclear: () => end(() => no(new Error("Confirmation timeout (60s), tx may still land"))) }; };
  const mount = async (u: () => React.ReactElement) => { h.flow.mockImplementation(async () => {}); const r = render(u()), a = later(); await pause(); return { ...a, go: async (w: PublicKey | null) => { page.wallet = w; await act(async () => { r.rerender(u()); }); await pause(); } }; };
  const press = async (id: string) => { await pause(); fireEvent.click(box(id)); await pause(); };
  const short = async () => { fireEvent.click(box("seat-side-short")); type("seat-money", "5"); await press("seat-submit"); };
  for (const away of [null, two]) {
    const how = away ? "another wallet is connected" : "the wallet is disconnected";
    it(`withdraw 10, ${how}, it lands, the first wallet comes back: the box is empty`, async () => {
      const p = await mount(ui.acct); type("seat-amount", "10"); await press("seat-withdraw"); await p.go(away); if (away) expect([box("seat-amount").value, box("seat-amount").readOnly]).toEqual(["", false]); /* the press took its box along: the next wallet is not locked by it */
      await p.land(); await p.go(one); expect([box("seat-amount").value, box("seat-amount").readOnly]).toEqual(["", false]); expect(sent()).toEqual(["withdraw 10000000"]);
    });
    it(`Short of $5, ${how}, it lands, the first wallet comes back: it is not offered again`, async () => {
      const p = await mount(ui.trade); await short(); await p.go(away); if (away) await press("seat-submit"); await p.land(); await p.go(one); expect(box("seat-money").value).toBe(""); expect(sent()).toEqual([SHORT]);
    });
    it(`Short of $5, ${how}, Short is tapped again, the answer is unclear: its button is off for every wallet, and the amount stands only in the box of the one that pressed`, async () => {
      const p = await mount(ui.trade); await short(); await p.go(away); fireEvent.click(box("seat-side-short")); await p.unclear(); for (const w of [one, two]) { await p.go(w); expect(box("seat-money").value).toBe(w === one ? "5" : ""); expect(box("seat-submit")).toBeDisabled(); await press("seat-submit"); } expect(sent()).toEqual([SHORT]);
    });
  }
  it("a Short of $5 is declined, a Long of $2 is typed with another wallet, back to the first: the screen stays that Long", async () => {
    const p = await mount(ui.trade); h.flow.mockReset(); h.flow.mockImplementation(DECLINED); await short(); await p.go(two); fireEvent.click(box("seat-side-long")); type("seat-money", "2"); await p.go(one); expect([side(), box("seat-money").value]).toEqual(["Long", "2"]); await press("seat-submit"); expect(sent()).toEqual([SHORT, expect.stringMatching(/^Long 19\d{3}$/)]);
  });
});
it("a declined order keeps its market on screen, one that went through does not", () => {
  const r = renderHook(() => ({ box: useTypedAmount("order", "M1"), owner: useTypedOwner("order") })), press = (o: "failed" | "landed") => { const pressed = r.result.current.box.sending; act(() => { pressed()(o); }); };
  act(() => r.result.current.box.type("0.001")); press("failed"); expect(r.result.current.owner).toBe("M1"); press("landed"); expect(r.result.current.owner).toBeNull();
});
