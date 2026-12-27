// @vitest-environment happy-dom
/**
 * Pack C 4 (rw-final-appc-1227-r3, FAIL 6.8): what the order box, the close and the pay-out say about money, each finding as a row. The desk is the real one; the chain, the servers and the wallet are
 * stand-ins. What the real programs have to say about it (1, 5, 9): packc4-money-1227.it.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), seatOrder: vi.fn(), planLeave: vi.fn(), planEnter: vi.fn(), rules: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), limitsOfSeat: () => m.rules }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => m.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planLeave: (...a: unknown[]) => m.planLeave(...a), planEnter: (...a: unknown[]) => m.planEnter(...a) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => KEY, put: async () => {}, make: async () => KEY, drop: async () => {} }) }));
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { SeatClose, SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { filledText, STAYS } from "@/lib/engine/addons/seat/words";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = F.market.markPrice, at = k();
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
let chain: { size: bigint; equity: bigint; seq: bigint; short?: boolean };
const start = async (first: typeof chain) => {
  chain = first; const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() }, portfolio = k();
  const view = () => ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n, end: 1n << 60n, place: 0 }], portfolio },
    account: { equity: chain.equity, capital: chain.equity, lockedMargin: 0n, positions: chain.size ? [{ side: chain.short ? "short" : "long", size: chain.size, notional: (chain.size * P) / U, pnl: 0n }] : [] }, slot: 100n, at: Date.now() });
  m.readPool.mockImplementation(async () => ({ pool, cfg: {} })); m.readSeatView.mockImplementation(async () => view());
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  m.wallet = { publicKey: me, signTransaction: async (t: unknown) => t }; acc.wallet = me;
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, dep: { risk: { program }, orderServers: ["ws://packc4"] } } as never, it_ = { riskCfg: cfg, bySeat: true, seat: view(), official: true, asset: "NEET", markPrice: P, limitsInput: F } as never;
  const r = renderHook(() => useSeat(ctx, it_, async () => {}), { wrapper: wrap }); await waitFor(() => expect(r.result.current.view).toBeTruthy()); await waitFor(() => expect(r.result.current.knows).toBe(true)); return r;
};
const fills = (after: Partial<typeof chain>) => m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { chain = { ...chain, seq: chain.seq + 1n, ...after }; const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n, exit: false }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
beforeEach(() => { vi.clearAllMocks(); m.rules = null; sessionStorage.clear(); m.planLeave.mockImplementation(async (a: { amount?: bigint }) => ({ closes: a.amount === undefined, amount: a.amount ?? chain.equity })); m.planEnter.mockResolvedValue({}); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => ({ signature: "out", plan: await plan() })); });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("2: a part is closed and the pay-out is declined", () => {
  const decline = async (press: (d: SeatDesk) => Promise<unknown>, left: bigint) => { const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); fills({ size: left }); m.runPlan.mockRejectedValue(new Error("User rejected the request.")); await act(async () => { await press(r.result.current); }); return r.result.current; };
  it.each([["the close box", (d: SeatDesk) => d.close(P, 25)], ["the order box", (d: SeatDesk) => d.trade({ buys: false, qty: 25n * U, worst: P, reduceOnly: true } as never)]] as const)("from %s: the page names the money, where it stands, and buttons that are there and send that much", async (_n, press) => {
    const d = await decline(press, 75n * U), t = d.status!.text; expect(d.status!.tone).toBe("bad"); expect(t).not.toMatch(/waits for you|Send to wallet/); expect(t).toContain("$12,500.00 stands behind what is still open"); expect(t).toContain("press Add money"); expect(t).toMatch(/type the amount and press Send\.$/);
    // the way that is named, walked
    m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => ({ signature: "out", plan: await plan() })); m.planLeave.mockClear();
    render(<SeatMoney d={d} it={{ limitsInput: F } as never} />); fireEvent.click(screen.getByRole("button", { name: "Add money", expanded: false })); fireEvent.change(screen.getByTestId("seat-amount"), { target: { value: "12500" } }); const send = screen.getByTestId("seat-withdraw"); expect(send.textContent).toBe("Send $12,500.00");
    await act(async () => { fireEvent.click(send); }); expect(m.planLeave.mock.calls.map((c) => (c[0] as { amount?: bigint }).amount)).toEqual([12_500n * U]);
  });
  it("all of it closed: the money waits, and the button that is named is there", async () => { const d = await decline((x) => x.close(P, 100), 0n); expect(d.status!.text).toContain("press Send to wallet"); render(<SeatMoney d={d} it={{ limitsInput: F } as never} />); expect(screen.getByRole("button", { name: "Send to wallet" })).toBeTruthy(); });
  it("the chain does not show the close: both ways are named, for nobody knows which one it is", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 }); try {
      const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); m.seatOrder.mockImplementation(async () => ({ kind: "filled", fill: { sig: "f", px: P, qty: 25n * U, slot: 101n } })); await act(async () => { await r.result.current.close(P, 25); });
      const t = r.result.current.status!.text; expect(t).toContain("does not show the close yet"); expect(t).toContain("with nothing open press Send to wallet"); expect(t).toContain("with a part still open the money is under Add money"); expect(m.planLeave).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  }, 20_000);
});

describe("5: a part near the market's most leverage, when the close itself raises the limit", () => {
  it("the wallet signs what the rules after the fill let go, of the same answer as the position, not of the page's last drawing", async () => {
    const r = await start({ size: 100n * U, equity: 3_000n * U, seq: 1n }), reads = m.readSeatView.getMockImplementation()!; fills({ size: 50n * U }); m.readSeatView.mockImplementation(async (...a: unknown[]) => { if (chain.seq === 2n) { m.rules = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n } }; (a[4] as ((r: object) => void) | undefined)?.({}); m.rules = null; } return reads(...a); });
    await act(async () => { await r.result.current.close(P, 50); }); expect(m.planLeave.mock.calls.map((c) => (c[0] as { amount?: bigint }).amount)).toEqual([1_500n * U]); // at 2x it would be $475: half of $3,000 is behind the half that is closed
  });
});

describe("7: an order that turns a position round", () => {
  it("the page says the position that it left, not the whole order, and that the other one is closed", async () => {
    const r = await start({ size: 8n * U, equity: 1_000n * U, seq: 1n }); fills({ size: 4n * U, short: true }); await act(async () => { await r.result.current.trade({ buys: false, qty: 12n * U, worst: P, reduceOnly: false } as never); });
    expect(r.result.current.status).toMatchObject({ tone: "good", text: "Short 4 NEET at $100.00. Your long of 8 NEET is closed" });
  });
  it("a plain opening, an addition and a close keep their words", () => {
    const f = { px: P, qty: 12n * U, exit: false }; expect([filledText(f, false, "NEET", 1n, 0n), filledText(f, false, "NEET", 1n, -8n * U), filledText({ ...f, exit: true }, false, "NEET", 1n, 12n * U)]).toEqual(["Short 12 NEET at $100.00", "Short 12 NEET at $100.00", "Closed 12 NEET at $100.00"]);
  });
});

const limitsOf = (lev: bigint) => ({ ...F, cfg: { ...F.cfg, ceilX100: lev, lLaunch: lev }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } });
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limitsOf(500n), limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const seat = (size = 0n, seq = 1n) => ({ address: at, slot: 1000n, seat: { asked: false, forced: false, askQty: 0n, askTime: 0n, askSlot: 0n, ownSlot: 0n, seq, keys: [], portfolio: at }, account: { equity: 1_000n * U, capital: 1_000n * U, lockedMargin: 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}, px = P) => ({ of: "w/m/1", view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: () => new Promise(() => {}), close: () => new Promise(() => {}), leave: vi.fn(async () => true), ...o }) as unknown as SeatDesk;
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
describe("8: the wallet's window is open and the price goes on", () => {
  const FIGS = ["seat-size", "seat-pays", "seat-liq", "seat-expected", "seat-cost", "seat-lever-now", "seat-worst", "seat-margin"], figs = () => FIGS.map((x) => `${x}=${text(x)}`);
  it("size, leverage, liquidation price and \"You pay at most\" stay those of the order that is being signed, and move again after it", () => {
    let sent: { worst: bigint } | null = null; const page = (px: bigint, busy: "buy" | null) => <SeatTicket it={item({ markPrice: (P + px) / 2n })} d={desk({ busy, trade: (w: never) => { sent = w; return new Promise(() => {}); } }, px)} buys setBuys={() => {}} />;
    const { rerender } = render(page(P, null)); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } }); fireEvent.change(screen.getByTestId("seat-lever"), { target: { value: "5" } }); const was = figs(); fireEvent.click(screen.getByTestId("seat-submit"));
    expect(sent).not.toBeNull(); for (const f of [103n, 97n]) { rerender(page((P * f) / 100n, "buy")); expect(figs()).toEqual(was); }
    rerender(page((P * 103n) / 100n, null)); expect(figs()).not.toEqual(was);
  });
  it("a close: its limit and what it brings stay too, until the position itself has changed", () => {
    const page = (px: bigint, busy: "close" | null, size = 10n * U) => <SeatClose it={item({ markPrice: px })} d={desk({ busy, view: seat(size, size === 10n * U ? 1n : 2n), comes: (q: bigint, at_: bigint) => ({ out: (q * at_) / U, owed: 0n }) }, px)} />, says = () => ["seat-close-gets", "seat-close-worst", "seat-close-about"].map(text);
    const { rerender } = render(page(P, null)), was = says(); expect(was[0]).toContain("$1,000.00"); rerender(page((P * 97n) / 100n, "close")); expect(says()).toEqual(was); rerender(page((P * 97n) / 100n, "close", 5n * U)); expect(says()[0]).toContain("$485.00");
  });
});

describe("9: money is taken out in a second window while the first one waits for the wallet", () => {
  const add = async (size: bigint, after: bigint, first: object = { amount: 50n * U, of: 50n * U }) => {
    const r = await start({ size, equity: 1_000n * U, seq: 1n }); fills({}); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); chain = { ...chain, equity: after }; return { signature: "in", plan: p }; });
    await act(async () => { await r.result.current.trade({ buys: true, qty: 5n * U, worst: P, reduceOnly: false } as never, first as never); }); return r.result.current.status!;
  };
  it("$800 of the $1,000 behind the position left: the order that adds does not go out, and the page says why and where the money is", async () => {
    const s = await add(10n * U, 250n * U); expect(m.seatOrder).not.toHaveBeenCalled(); expect(s).toMatchObject({ tone: "bad", text: "Money behind your position has left since you pressed, so no order was sent. Your money is in and stands behind your position now. What the position does not need can go back to your wallet, under Add money." });
  });
  it("nothing left: the order goes out", async () => { await add(10n * U, 1_050n * U); expect(m.seatOrder).toHaveBeenCalledTimes(1); });
});

describe("\"Send all of that\" signs the figure beside it", () => {
  it("the amount that is shown goes to the wallet's window, in whole cents", () => {
    const leave = vi.fn(async () => true), v = seat(U), page = (money: bigint, busy: "withdraw" | null = null) => <SeatMoney it={item({ limitsInput: F })} d={desk({ view: { ...v, account: { ...v.account, capital: money, equity: money } }, leave, busy })} />; acc.wallet = k(); const { rerender } = render(page(500n * U + 4_321n)); fireEvent.click(screen.getByTestId("seat-money-open"));
    const shown = text("seat-free")!; expect(shown).toBe("$449.50"); fireEvent.click(screen.getByTestId("seat-withdraw")); expect(leave).toHaveBeenCalledWith(449_500_000n, expect.anything());
    rerender(page(480n * U, "withdraw")); expect(text("seat-free"), "while the wallet asks").toBe("$449.50"); rerender(page(480n * U)); expect(text("seat-free")).toBe("$429.50");
  });
  it("the price moved and that much may not go any more: the page says so, and nothing went out", async () => {
    const r = await start({ size: U, equity: 500n * U, seq: 1n }); m.runPlan.mockRejectedValue(new Error("That is more than you can take out right now.")); await act(async () => { await r.result.current.leave(449_500_000n); }); expect(r.result.current.status).toMatchObject({ tone: "bad", text: STAYS });
  });
});
