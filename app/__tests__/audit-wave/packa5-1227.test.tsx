// @vitest-environment happy-dom
/**
 * Review of pack A, round 4 (27 Dec), on the page: the real desk (useSeat) with stand-ins for the chain, the servers and the wallet. A1: a stranger's atom holds no money in. A2: "Finish it myself" that
 * fills a part. A5: a pay-out that waits for the wallet holds up no close. A7: an order goes out only on the money it was made for. A9, A10: words. The same money on the real programs: packa5-1227.it.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), seatOrder: vi.fn(), planLeave: vi.fn(), planEnter: vi.fn(), planSettleClose: vi.fn(), seatAfter: vi.fn(), rules: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a), seatAfter: (...a: unknown[]) => m.seatAfter(...a) }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), limitsOfSeat: () => m.rules }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => m.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planLeave: (...a: unknown[]) => m.planLeave(...a), planEnter: (...a: unknown[]) => m.planEnter(...a), planSettleClose: (...a: unknown[]) => m.planSettleClose(...a) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => KEY, put: async () => {}, make: async () => KEY, drop: async () => {} }) }));
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { SeatClose, SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { KEPT, MONEY_WAITS, PART_CLOSED, PART_WAITS } from "@/lib/engine/addons/seat/words";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = F.market.markPrice, at = k();
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
let chain: { size: bigint; equity: bigint; seq: bigint; short?: boolean; asked?: boolean };
const start = async (first: typeof chain) => {
  chain = first; const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() }, portfolio = k();
  const view = () => ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: !!chain.asked, forced: false, askSlot: 0n, ownSlot: 20n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n, end: 1n << 60n, place: 0 }], portfolio },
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

const limitsOf = (lev: bigint) => ({ ...F, cfg: { ...F.cfg, ceilX100: lev, lLaunch: lev }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } });
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limitsOf(500n), limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const seat = (size = 0n, seq = 1n) => ({ address: at, slot: 1000n, seat: { asked: false, forced: false, askQty: 0n, askTime: 0n, askSlot: 0n, ownSlot: 0n, seq, keys: [], portfolio: at }, account: { equity: 1_000n * U, capital: 1_000n * U, lockedMargin: 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}, px = P) => ({ of: "w/m/1", view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: () => new Promise(() => {}), close: () => new Promise(() => {}), leave: vi.fn(async () => true), ...o }) as unknown as SeatDesk;
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;

const settle = (ms = 400) => new Promise((x) => setTimeout(x, ms)), lacks = (code: number) => new Error(`custom program error: 0x${code.toString(16)}`);
const stays = () => m.planLeave.mock.calls.map((c) => { const a = c[0] as { amount?: bigint; stays?: boolean }; return { amount: a.amount, stays: !!a.stays }; });
/** the wallet and the chain, as runPlan sees them: every call is one window */
const windows = (answers: (n: number, plan: { closes: boolean }) => void) => { let n = 0; m.planLeave.mockImplementation(async (a: { amount?: bigint; stays?: boolean }) => ({ closes: a.amount === undefined && !a.stays, amount: a.amount ?? chain.equity, ...(a.stays ? { kept: true } : {}) })); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<{ closes: boolean }>) => { const p = await plan(); answers(++n, p); return { signature: "out", plan: p }; }); return () => n; };

describe("A1: a stranger puts an atom into the account while the wallet's window is open", () => {
  it.each([["Send to wallet", 0n], ["the pay-out after a full close", 100n * U]] as const)("%s: the closing is refused (119), the money is asked for alone at once and goes", async (_n, size) => {
    const r = await start({ size, equity: 500n * U, seq: 1n }); if (size) fills({ size: 0n }); const n = windows((_, p) => { if (p.closes) throw lacks(119); });
    await act(async () => { await (size ? r.result.current.close(P, 100) : r.result.current.leave()); });
    expect(n()).toBe(2); expect(stays()).toEqual([{ amount: undefined, stays: false }, { amount: undefined, stays: true }]); expect(r.result.current.status).toMatchObject({ tone: "good", text: `$500.00 went to your wallet. ${KEPT}` });
  });
  it.each([["the person's own no", "User rejected the request."], ["an answer that got lost", "It may still land."]])("%s is no refusal: the wallet is not asked a second time", async (_n, why) => {
    const r = await start({ size: 0n, equity: 500n * U, seq: 1n }), n = windows(() => { throw new Error(why); }); await act(async () => { await r.result.current.leave(); }); expect(n()).toBe(1); expect(r.result.current.status!.tone).toBe("bad");
  });
  it("an amount beside a position closes nothing: refused is refused", async () => { const r = await start({ size: 10n * U, equity: 500n * U, seq: 1n }), n = windows(() => { throw lacks(1025); }); await act(async () => { await r.result.current.leave(50n * U); }); expect(n()).toBe(1); expect(r.result.current.status).toMatchObject({ tone: "bad" }); });
});

describe("A2: \"Finish it myself\" fills a part and the rest is still asked for", () => {
  it.each([[50n * U, true], [0n, false]])("%s left, still asked: %s", async (left, asked) => {
    const r = await start({ size: 100n * U, equity: 500n * U, seq: 1n, asked: true }); m.planSettleClose.mockResolvedValue({}); m.seatAfter.mockImplementation(async () => ({ held: chain.size, asked: !!chain.asked })); let n = 0;
    m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); if (n++ === 0) chain = { ...chain, size: left, asked }; else if (chain.asked) throw lacks(1042); return { signature: "s", plan: p }; });
    await act(async () => { await r.result.current.settleClose(); }); const s = r.result.current.status!; expect(s.tone).toBe("good"); expect(s.text).not.toMatch(/Nothing happened/); expect(m.planLeave).toHaveBeenCalledTimes(left ? 0 : 1); if (left) expect(s.text).toBe(`${PART_CLOSED} ${PART_WAITS}`);
  });
});

describe("A5: a part is closed and the wallet does not answer the pay-out", () => {
  it("the rest can be closed meanwhile, on the page too; what the first window signs afterwards is not sent, and says nothing over the second", async () => {
    const wallet = { sign: null as null | (() => void), asked: 0 }, r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), sent: string[] = [];
    m.wallet = { ...(m.wallet as object), signTransaction: () => { wallet.asked++; return wallet.asked === 1 ? new Promise((ok) => { wallet.sign = () => ok({}); }) : Promise.resolve({}); } }; r.rerender();
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({}); sent.push(`${p.amount / U}`); return { signature: "out", plan: p }; });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); await settle(); }); expect(r.result.current).toMatchObject({ busy: "withdraw", outWaits: true });
    render(<SeatClose it={{ limitsInput: F, markPrice: P, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n } } as never} d={r.result.current} />); expect((screen.getByTestId("seat-close") as HTMLButtonElement).disabled).toBe(false);
    // nothing else goes past it: an opening waits for the wallet as before
    let bought: unknown = null; await act(async () => { bought = await r.result.current.trade({ buys: true, qty: U, worst: P, reduceOnly: false } as never); }); expect(bought).toBe(false); expect(m.seatOrder).toHaveBeenCalledTimes(1);
    fills({ size: 0n, equity: 50_000n * U }); let ok: unknown = null; await act(async () => { ok = await r.result.current.close(P, 100); }); expect(ok).toBe(true); expect(chain.size).toBe(0n); expect(sent).toEqual(["50000"]);
    const said = r.result.current.status!.text; expect(said).toBe("$50,000.00 went to your wallet."); await act(async () => { wallet.sign!(); await settle(50); }); expect(sent).toEqual(["50000"]); expect(r.result.current.status!.text).toBe(said); expect(r.result.current).toMatchObject({ busy: null, outWaits: false });
  });
});

describe("A7, A10: the money an order was made for, and money that is added", () => {
  it.each([[20n, 0], [100n, 1]])("this browser may trade and the wallet pays nothing: made for $100, and $%s waits here now", async (has, orders) => {
    const r = await start({ size: 0n, equity: has * U, seq: 1n }); fills({ size: 10n * U }); await act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false, of: 100n * U } as never); });
    expect(m.seatOrder).toHaveBeenCalledTimes(orders); if (!orders) expect(r.result.current.status).toMatchObject({ tone: "bad", text: `Less of your money here counts for an order than when you pressed, so no order was sent. ${MONEY_WAITS}` });
  });
  it("the box says what money its order was made for", () => {
    const sent: { of?: bigint }[] = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U; render(<SeatTicket it={item({ limitsInput: F })} d={desk({ mayTrade: true, view: seat(), trade: (w: never) => { sent.push(w); return new Promise(() => {}); } })} buys setBuys={() => {}} />); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } });
    expect(document.body.textContent).toContain("$1,000.00 waits here and is used first."); expect(screen.getByTestId("seat-money-all").textContent).toContain("All $1,000.00 that waits here stands behind this position, not only what you type."); fireEvent.click(screen.getByTestId("seat-submit")); expect(sent).toMatchObject([{ of: 1_000n * U }]);
  });
  it.each([[0n, "gone"], [100n * U, "there"]])("money is added and the position is %s by then", async (left) => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); chain = { ...chain, size: left, equity: 90n * U }; return { signature: "in", plan: p }; });
    await act(async () => { await r.result.current.enter(50n * U, false); }); expect(r.result.current.status).toMatchObject({ tone: "good", text: left ? "Your money is behind your position." : MONEY_WAITS });
  });
});

describe("A11: \"all of it\" is of the position as it was then", () => {
  it("the position became another one: the slider's \"all\" does not carry over to it", () => {
    acc.wallet = k(); acc.tokenBalance = 5_000n * U; const sent: { qty: bigint }[] = [], page = (size: bigint, seq: bigint, px = P) => <SeatTicket it={item({ limitsInput: F, markPrice: px })} d={desk({ mayTrade: true, view: seat(size, seq), trade: (w: never) => { sent.push(w); return new Promise(() => {}); } }, px)} buys={false} setBuys={() => {}} />;
    const { rerender } = render(page(10n * U, 1n)); fireEvent.click(screen.getByTestId("seat-share-100")); rerender(page(30n * U, 2n)); fireEvent.click(screen.getByTestId("seat-submit")); expect(sent).toHaveLength(1); expect(sent[0]!.qty).toBe(10n * U);
  });
});
