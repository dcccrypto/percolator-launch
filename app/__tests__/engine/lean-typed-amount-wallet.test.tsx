// @vitest-environment happy-dom
/** council ui-typed-kept-r3 F1 and F2: the wallet is changed after a declined press, or a side is chosen while no market trades. What is on screen is what the next press sends. */
import { __forgetTypedForTest, useTypedAmount, useTypedOwner } from "@/hooks/lean/useTypedAmount";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, render, renderHook, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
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
const h = vi.hoisted(() => ({ flow: vi.fn(), me: null as unknown as PublicKey, refresh: (async () => {}) as () => Promise<void>, read: (async () => []) as () => Promise<unknown[]>, items: null as unknown }));
h.me = me;
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => null })); // it draws on a canvas, which this environment does not have
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => { const c = new Map<unknown, object>(); return { useWalletCompat: () => { if (!c.has(h.me)) c.set(h.me, { publicKey: h.me, connected: !!h.me, signTransaction: async (x: unknown) => x }); return c.get(h.me)!; }, useConnectionCompat: () => ({ connection: null }) }; });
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
    useLeanAccount: () => ({ actions: useLeanActions(adapter, conn, refresh), wallet: h.me, quoteDecimals: 6, vault: null, tokenBalance: 5000n * U, refresh, account }),
    useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  };
});
vi.mock("@/components/lean/app/shared", async (orig) => {
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...(await orig<object>()), HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions") };
});
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { AccountPanel } from "@/components/lean/app/shared";
import { BufferTrancheList } from "@/components/lean/addons/BufferTranchePanel";

const box = (id: string) => screen.getAllByTestId(id)[0] as HTMLInputElement;
beforeEach(() => { h.flow.mockReset(); h.refresh = async () => {}; h.read = async () => []; h.items = [item]; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

const one = me, two = Keypair.generate().publicKey, other = Keypair.generate().publicKey;
const type = (id: string, v: string) => fireEvent.change(box(id), { target: { value: v } }), pause = (ms = 30) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const click = async (id: string, times: number) => { await waitFor(() => expect(box(id)).toBeEnabled()); fireEvent.click(box(id)); await waitFor(() => expect(h.flow).toHaveBeenCalledTimes(times)); await pause(); };
const sent = () => h.flow.mock.calls.map((c) => { const x = c[1] as { buys: boolean; qty: bigint } | bigint | undefined; return c[0] === "trade" ? `${(x as { buys: boolean }).buys ? "Long" : "Short"} ${(x as { qty: bigint }).qty}` : `${c[0]} ${x === undefined ? "everything" : x}`; });
const Root = ({ children }: { children: React.ReactNode }) => <>{children}</>;
const withOi = (x: MarketItem, oi: bigint): MarketItem => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, market: { ...x.limitsInput.market, oiLong: oi, oiShort: oi } } : x.limitsInput });
const A = withOi(item, 10n * U), B = withOi({ ...item, address: other, label: "B", asset: "BTC" }, 5n * U);
const quiet = (x: MarketItem) => ({ ...x, halted: true, funding: { ...x.funding, dtSlots: 100_000n, maxStalenessSlots: 600n } as MarketItem["funding"] });
beforeEach(() => { h.me = one; h.flow.mockImplementation(DECLINED); });

describe("another wallet after a declined press", () => {
  const Ui = { withdraw: () => <Root><AccountPanel /></Root>, trade: () => <Root><LeanTrade market={addr.toBase58()} /></Root> };
  const to = async (r: ReturnType<typeof render>, ui: () => React.ReactElement, how: string) => { if (how === "after a disconnect") { h.me = null as never; await act(async () => { r.rerender(ui()); }); await pause(); } h.me = two; await act(async () => { r.rerender(ui()); }); await pause(); };
  for (const how of ["directly", "after a disconnect"]) {
    it(`withdraw 10 declined, wallet changed ${how}: the next press takes out 10, not everything`, async () => {
      const r = render(Ui.withdraw()); await pause(); type("lean-withdraw-input", "10"); await click("lean-withdraw-submit", 1); await to(r, Ui.withdraw, how);
      expect([box("lean-withdraw-input").value, box("lean-withdraw-submit").textContent]).toEqual(["10", "Withdraw"]); await click("lean-withdraw-submit", 2); expect(sent()).toEqual(["withdraw 10000000", "withdraw 10000000"]);
    });
    it(`Short 0.001 declined, wallet changed ${how}: the next press is the same Short`, async () => {
      const r = render(Ui.trade()); await pause(); fireEvent.click(box("lean-side-short")); type("lean-size-input", "0.001"); await click("lean-open-submit", 1); await to(r, Ui.trade, how);
      await click("lean-open-submit", 2); expect(sent()).toEqual(["Short 1000", "Short 1000"]);
    });
  }
  it("withdraw 10 typed, not pressed, wallet changed directly: 10", async () => { const r = render(Ui.withdraw()); await pause(); type("lean-withdraw-input", "10"); await to(r, Ui.withdraw, "directly"); await click("lean-withdraw-submit", 1); expect(sent()).toEqual(["withdraw 10000000"]); });
  it("disconnected, Short 0.001 typed, another wallet connected: Short 0.001", async () => {
    const r = render(Ui.trade()); await pause(); h.me = null as never; await act(async () => { r.rerender(Ui.trade()); }); await pause();
    fireEvent.click(box("lean-side-short")); type("lean-size-input", "0.001"); h.me = two; await act(async () => { r.rerender(Ui.trade()); }); await pause(); await click("lean-open-submit", 1); expect(sent()).toEqual(["Short 1000"]);
  });
});
it("a buffer deposit of 50 is declined; the wallet is disconnected or changed, and comes back: 50", async () => {
  const books = { L: { sv: 100n * U, claim: 100n * U, jv: 100n * U, jclaim: 100n * U }, seniorShares: 100n * U, decimals: 6 }, id = addr.toBase58();
  const card = { address: addr, problems: [], view: { cfg: { minDeposit: U, exitDelay: 600n, exitWindow: 150n, market: addr }, decimals: 6, imReceipt: {}, now: 100n }, quote: { disclosure: ["t"], books, depositsBlocked: false, problems: [] }, receipts: [] };
  const data = { cards: [card], error: null, status: null, actionError: null, busy: null, refresh: async () => {}, deposit: async (_: unknown, __: bigint, s?: (o: string) => void) => s?.("failed") } as never;
  const Ui = () => <Root><BufferTrancheList key={(h.me as PublicKey | null)?.toBase58() ?? "none"} connected={!!h.me} data={data} /></Root>, r = render(<Ui />), go = async (w: PublicKey | null) => { h.me = w as never; await act(async () => { r.rerender(<Ui />); }); };
  type(`bt-deposit-amount-${id}`, "50"); fireEvent.click(box(`bt-deposit-${id}`));
  for (const away of [null, two]) { await go(away); await go(one); expect(box(`bt-deposit-amount-${id}`).value).toBe("50"); }
});
it("the start size is pressed and declined, then the market's room changes: the next press sends the size that was pressed", async () => {
  const room = (x: MarketItem, by: bigint) => ({ ...x, limitsInput: x.limitsInput ? { ...x.limitsInput, lpEquity: x.limitsInput.lpEquity / by } : x.limitsInput }), Ui = () => <Root><LeanTrade market={addr.toBase58()} /></Root>;
  h.items = [room(item, 20n)]; const r = render(<Ui />); await pause(); const start = box("lean-size-input").value; await click("lean-open-submit", 1);
  h.items = [item]; await act(async () => { r.rerender(<Ui />); }); await pause(); expect(box("lean-size-input").value).toBe(start); await click("lean-open-submit", 2); expect(sent()[1]).toBe(sent()[0]);
  cleanup(); __forgetTypedForTest(); render(<Ui />); await pause(); expect(box("lean-size-input").value).not.toBe(start); // the start size did move
});
describe("/trade while no market has a price", () => {
  const Ui = () => <Root><LeanTrade /></Root>;
  it("a side is chosen, nothing typed, another market trades first: the page stays on the market the side was chosen for", async () => {
    h.items = [quiet(A), quiet(B)]; const r = render(Ui()); await pause(); fireEvent.click(box("lean-side-short")); expect(box("lean-open-submit").textContent).toMatch(/^Short .* SOL/);
    h.items = [quiet(A), B]; await act(async () => { r.rerender(Ui()); }); await pause(); expect(box("lean-open-submit").textContent).toMatch(/^Short .* SOL/);
  });
  it("untouched: it goes to the market that trades first", async () => {
    h.items = [quiet(A), quiet(B)]; const r = render(Ui()); await pause(); h.items = [quiet(A), B]; await act(async () => { r.rerender(Ui()); }); await pause(); expect(box("lean-open-submit").textContent).toMatch(/^Long .* BTC/);
  });
});
/** the answer to a press comes while another wallet, or none, is connected */
describe("the wallet is changed while a press is out", () => {
  const ui = { acct: () => <AccountPanel />, trade: () => <LeanTrade market={addr.toBase58()} /> };
  const later = () => { let ok!: () => void, no!: (e: Error) => void; const p = new Promise<void>((a, b) => { ok = a; no = b; }); h.flow.mockImplementationOnce(() => p); const end = async (f: () => void) => { await act(async () => f()); await pause(); }; return { land: () => end(ok), unclear: () => end(() => no(new Error("Confirmation timeout (60s), tx may still land"))) }; };
  const mount = async (u: () => React.ReactElement) => { h.flow.mockImplementation(async () => {}); const r = render(u()), a = later(); await pause(); return { ...a, go: async (w: PublicKey | null) => { h.me = w as never; await act(async () => { r.rerender(u()); }); await pause(); } }; };
  const press = async (id: string) => { await pause(); fireEvent.click(box(id)); await pause(); };
  const short = async () => { fireEvent.click(box("lean-side-short")); type("lean-size-input", "0.001"); await press("lean-open-submit"); };
  for (const away of [null, two]) {
    const how = away ? "another wallet is connected" : "the wallet is disconnected";
    it(`withdraw 10, ${how}, it lands, the first wallet comes back: the box is empty`, async () => {
      const p = await mount(ui.acct); type("lean-withdraw-input", "10"); await press("lean-withdraw-submit"); await p.go(away); if (away) expect([box("lean-withdraw-input").value, box("lean-withdraw-input").readOnly]).toEqual(["10", true]);
      await p.land(); await p.go(one); expect([box("lean-withdraw-input").value, box("lean-withdraw-input").readOnly]).toEqual(["", false]); expect(sent()).toEqual(["withdraw 10000000"]);
    });
    it(`Short 0.001, ${how}, it lands, the first wallet comes back: it is not offered again`, async () => {
      const p = await mount(ui.trade); await short(); await p.go(away); if (away) await press("lean-open-submit"); await p.land(); await p.go(one); expect(box("lean-size-input").value).not.toBe("0.001"); expect(sent()).toEqual(["Short 1000"]);
    });
    it(`Short 0.001, ${how}, Short is tapped again, the answer is unclear: the box is empty and its button off for every wallet`, async () => {
      const p = await mount(ui.trade); await short(); await p.go(away); fireEvent.click(box("lean-side-short")); await p.unclear(); for (const w of [one, two]) { await p.go(w); expect(box("lean-size-input").value).toBe(""); await press("lean-open-submit"); } expect(sent()).toEqual(["Short 1000"]);
    });
  }
  it("Short 0.001 is declined, Long 0.0005 is typed with another wallet, back to the first: the screen stays Long 0.0005", async () => {
    const p = await mount(ui.trade); h.flow.mockReset(); h.flow.mockImplementation(DECLINED); await short(); await p.go(two); fireEvent.click(box("lean-side-long")); type("lean-size-input", "0.0005"); await p.go(one); await press("lean-open-submit"); expect(sent()).toEqual(["Short 1000", "Long 500"]);
  });
});
it("a declined order keeps its market on screen, one that went through does not", () => {
  const r = renderHook(() => ({ box: useTypedAmount("order", "M1"), owner: useTypedOwner("order") })), press = (o: "failed" | "landed") => { const pressed = r.result.current.box.sending; act(() => { pressed()(o); }); };
  act(() => r.result.current.box.type("0.001")); press("failed"); expect(r.result.current.owner).toBe("M1"); press("landed"); expect(r.result.current.owner).toBeNull();
});
