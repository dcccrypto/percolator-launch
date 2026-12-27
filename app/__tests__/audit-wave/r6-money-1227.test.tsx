// @vitest-environment happy-dom
/**
 * What readers of round 5's own repairs found in them (27 Dec), on the page: the real desk (useSeat) and ticket with stand-ins for the chain, the servers and the wallet. The money an order was made
 * for is all the money the page counted, and it is looked at again before a second try. A pay-out whose place a later close took says where its money is, and one that the wallet is asked for again
 * still holds up no close.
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
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { ASKED, EARLIER_WAITS, KEPT, KEPT_OPEN, STAYS_BEHIND, earlierStays, partStays } from "@/lib/engine/addons/seat/words";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = F.market.markPrice, at = k();
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
let chain: { size: bigint; equity: bigint; seq: bigint; short?: boolean; asked?: boolean };
const start = async (first: typeof chain, /** null: the node does not name the slot of a transaction */ named: number | null = 101) => {
  chain = first; const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() }, portfolio = k();
  const view = () => ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: !!chain.asked, forced: false, askSlot: 0n, ownSlot: 20n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n, end: 1n << 60n, place: 0 }], portfolio },
    account: { equity: chain.equity, capital: chain.equity, lockedMargin: 0n, positions: chain.size ? [{ side: chain.short ? "short" : "long", size: chain.size, notional: (chain.size * P) / U, pnl: 0n }] : [] }, slot: 100n, at: Date.now() });
  m.readPool.mockImplementation(async () => ({ pool, cfg: {} })); m.readSeatView.mockImplementation(async () => view());
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  m.wallet = { publicKey: me, signTransaction: async (t: unknown) => t }; acc.wallet = me;
  const ctx = { conn: { getSignatureStatus: async () => ({ value: named === null ? null : { slot: named } }) }, dep: { risk: { program }, orderServers: ["ws://packc4"] } } as never, it_ = { riskCfg: cfg, bySeat: true, seat: view(), official: true, asset: "NEET", markPrice: P, limitsInput: F } as never;
  const r = renderHook(() => useSeat(ctx, it_, async () => {}), { wrapper: wrap }); await waitFor(() => expect(r.result.current.view).toBeTruthy()); await waitFor(() => expect(r.result.current.knows).toBe(true)); return r;
};
const fills = (after: Partial<typeof chain>) => m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { chain = { ...chain, seq: chain.seq + 1n, ...after }; const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n, exit: false }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
beforeEach(() => { vi.clearAllMocks(); m.rules = null; sessionStorage.clear(); m.planLeave.mockImplementation(async (a: { amount?: bigint }) => ({ closes: a.amount === undefined, amount: a.amount ?? chain.equity })); m.planEnter.mockResolvedValue({}); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => ({ signature: "out", plan: await plan() })); });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

const limitsOf = (lev: bigint) => ({ ...F, cfg: { ...F.cfg, ceilX100: lev, lLaunch: lev }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } });
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, limitsInput: limitsOf(500n), limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const seat = (size = 0n, seq = 1n) => ({ address: at, slot: 1000n, seat: { asked: false, forced: false, askQty: 0n, askTime: 0n, askSlot: 0n, ownSlot: 0n, seq, keys: [], portfolio: at }, account: { equity: 1_000n * U, capital: 1_000n * U, lockedMargin: 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}, px = P) => ({ of: "w/m/1", view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: () => new Promise(() => {}), close: () => new Promise(() => {}), leave: vi.fn(async () => true), ...o }) as unknown as SeatDesk;

const settle = (ms = 400) => new Promise((x) => setTimeout(x, ms)), lacks = (code: number) => new Error(`custom program error: 0x${code.toString(16)}`);
/** the wallet and the chain, as runPlan sees them: every call is one window */
const windows = (answers: (n: number, plan: { closes: boolean }) => void) => { let n = 0; m.planLeave.mockImplementation(async (a: { amount?: bigint; stays?: boolean; own?: boolean }) => ({ closes: a.amount === undefined && !a.stays && !a.own, amount: a.amount ?? chain.equity, ...(a.stays || a.own ? { kept: true } : {}) })); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<{ closes: boolean }>) => { const p = await plan(); answers(++n, p); return { signature: "out", plan: p }; }); return () => n; };

const sellPart = (left: bigint) => fills({ size: left });
/** a sender like lib/tx.ts: the wallet signs, then it goes out; `again`: so many signatures come back too old and are asked for once more */
const sender = (sent: number[], again = 0) => m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); for (let i = 0; i <= again; i++) await d.wallet.signTransaction({}); sent.push(Number(p.amount) / 1e6); return { signature: "out", plan: p }; });
/** a wallet whose first windows stay open until the test answers them */
const holding = (first: number) => { const w = { asked: 0, sign: [] as (() => void)[] }; m.wallet = { ...(m.wallet as object), signTransaction: () => { w.asked++; return w.asked <= first ? new Promise((ok) => { w.sign.push(() => ok({})); }) : Promise.resolve({}); } }; return w; };
/** the first order comes too late, and before the second try the account has `left` */
const lateThen = (left: bigint) => { const on: number[] = []; m.seatOrder.mockImplementation(async () => { on.push(Number(chain.equity) / 1e6); if (on.length > 1) return { kind: "refused", why: "worst", text: "x" }; chain = { ...chain, equity: left }; return { kind: "refused", why: "late", text: "LATE" }; }); return on; };
const buy = (of: bigint) => ({ buys: true, qty: 10n * U, worst: P, reduceOnly: false, of }) as never;

describe("an order goes out on the money it was made for", () => {
  it("adding: money that left before the second try stops it", async () => {
    const r = await start({ size: 100n * U, equity: 1_000n * U, seq: 1n }), on = lateThen(200n * U);
    await act(async () => { await r.result.current.trade(buy(1_000n * U)); });
    expect(on).toEqual([1000]); expect(r.result.current.status!.text).toMatch(/Money behind your position has left/);
  });
  it("flat: the same, and with all of it there the second try goes out", async () => {
    const r = await start({ size: 0n, equity: 100n * U, seq: 1n }), on = lateThen(20n * U);
    await act(async () => { await r.result.current.trade(buy(100n * U)); });
    expect(on).toEqual([100]); expect(r.result.current.status!.text).toMatch(/Less of your money here counts/); cleanup();
    const s = await start({ size: 0n, equity: 100n * U, seq: 1n }), both = lateThen(100n * U); await act(async () => { await s.result.current.trade(buy(100n * U)); }); expect(both).toEqual([100, 100]);
  });
  it("with a deposit before it the refusal says once where the money is", async () => {
    const r = await start({ size: 100n * U, equity: 1_000n * U, seq: 1n }); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); chain = { ...chain, equity: 1_500n * U }; return { signature: "in", plan: p }; }); const on = lateThen(200n * U);
    await act(async () => { await r.result.current.trade(buy(1_500n * U), { amount: 500n * U, of: 1_500n * U }); });
    expect(on).toEqual([1500]); expect(r.result.current.status!.text.match(/Your money is in/g)).toHaveLength(1);
  });
  it("less is typed than waits here: the order says all the money that the page counted, and stops when that has gone", async () => {
    const sent: { w: unknown; f: { of: bigint } }[] = []; acc.wallet = k(); acc.tokenBalance = 5_000n * U;
    render(<SeatTicket it={item({ limitsInput: limitsOf(500n) })} d={desk({ view: seat(), trade: (w: unknown, f: { of: bigint }) => { sent.push({ w, f }); return new Promise(() => {}); } })} buys setBuys={() => {}} />);
    fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } }); fireEvent.click(screen.getByTestId("seat-submit")); expect(sent[0]!.f.of).toBe(1_000n * U); cleanup();
    const r = await start({ size: 0n, equity: 1_000n * U, seq: 1n }), on: number[] = []; m.seatOrder.mockImplementation(async () => { on.push(1); return { kind: "refused", why: "worst", text: "x" }; }); chain = { ...chain, equity: 105n * U };
    await act(async () => { await r.result.current.trade(sent[0]!.w as never, sent[0]!.f as never); }); expect(on).toEqual([]);
  });
  it("a deposit that the first read does not show yet is waited for", async () => {
    const r = await start({ size: 100n * U, equity: 1_000n * U, seq: 1n }, null); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); setTimeout(() => { chain = { ...chain, equity: 1_500n * U }; }, 300); return { signature: "in", plan: p }; });
    const on: number[] = []; m.seatOrder.mockImplementation(async () => { on.push(Number(chain.equity) / 1e6); return { kind: "refused", why: "worst", text: "SENT" }; });
    await act(async () => { await r.result.current.trade(buy(1_500n * U), { amount: 500n * U, of: 1_500n * U }); }); expect(on).toEqual([1500]);
  });
});

describe("the pay-out of a part, and a close that takes its place", () => {
  it("the later close is refused: the page says where the first part's money is, and the wallet's late yes sends nothing", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), sent: number[] = [], w = holding(1); r.rerender(); sender(sent); sellPart(75n * U);
    await act(async () => { void r.result.current.close(P, 25); await settle(); });
    m.seatOrder.mockImplementation(async () => ({ kind: "refused", why: "worst", text: "The price passed your limit. Nothing happened." })); await act(async () => { await r.result.current.close(P, 100); });
    expect(r.result.current.status!.text).toBe(`The price passed your limit. Nothing happened. ${earlierStays(12_500n * U)}`);
    await act(async () => { w.sign[0]!(); await settle(50); }); expect(sent).toEqual([]); expect(r.result.current.busy).toBeNull();
    // said once
    await act(async () => { await r.result.current.close(P, 100); }); expect(r.result.current.status!.text).toBe("The price passed your limit. Nothing happened.");
  });
  it("a second part goes out: the first one's money is named beside it", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), sent: number[] = [], w = holding(1); r.rerender(); sender(sent); sellPart(75n * U);
    await act(async () => { void r.result.current.close(P, 25); await settle(); }); sellPart(56_250_000n); await act(async () => { await r.result.current.close(P, 25); });
    // a quarter of what stood behind those 75, which is all but the first part's money: 37,500
    expect(sent).toEqual([9_375]); expect(r.result.current.status!.text).toContain(earlierStays(12_500n * U)); w.sign[0]!();
  });
  it("the money of the first part is no part of the second's, also in what is said when the wallet refuses", async () => {
    m.rules = F; const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), w = holding(1); r.rerender(); sender([]); sellPart(50n * U);
    await act(async () => { void r.result.current.close(P, 50); await settle(); }); expect(r.result.current.outWaits).toBe(true);
    m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { await plan(); throw new Error("User rejected the request."); }); sellPart(25n * U); await act(async () => { await r.result.current.close(P, 50); });
    // 50,000 for 100: 25 are still open and 12,500 is theirs
    expect(r.result.current.status!.text).toContain(partStays(37_500n * U)); w.sign[0]!();
  });
  it("a loss since has eaten into the first part's money: no more is named than is there", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), sent: number[] = [], w = holding(1); r.rerender(); sender(sent); sellPart(50n * U);
    await act(async () => { void r.result.current.close(P, 50); await settle(); }); fills({ size: 25n * U, equity: 20_000n * U }); await act(async () => { await r.result.current.close(P, 50); });
    expect(sent).toEqual([]); expect(r.result.current.status!.text).toContain(earlierStays(20_000n * U)); w.sign[0]!();
  });
  it("the later close is one that the wallet asks for: the first part's money is named with it, and still is when the chain shows the ask", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), w = holding(1); r.rerender(); sender([]); sellPart(50n * U);
    await act(async () => { void r.result.current.close(P, 50); await settle(); }); m.runPlan.mockImplementation(async () => { chain = { ...chain, asked: true }; return { signature: "ask", plan: {} }; });
    await act(async () => { await r.result.current.askClose(P); }); await act(async () => { await settle(50); }); expect(r.result.current.view!.seat.asked).toBe(true);
    expect(r.result.current.status!.text).toBe(`${ASKED} ${EARLIER_WAITS}`); w.sign[0]!();
  });
  it("all of the rest goes out: nothing is left to say", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), sent: number[] = [], w = holding(1); r.rerender(); sender(sent); sellPart(75n * U);
    await act(async () => { void r.result.current.close(P, 25); await settle(); }); sellPart(0n); await act(async () => { await r.result.current.close(P, 100); });
    expect(sent).toEqual([50_000]); expect(r.result.current.status!.text).not.toMatch(/The part you closed before/); w.sign[0]!();
  });
  it("the wallet is asked for it a second time: the rest can still be closed", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }), w = holding(2); r.rerender(); sender([], 1); sellPart(75n * U);
    await act(async () => { void r.result.current.close(P, 25); await settle(); }); await act(async () => { w.sign[0]!(); await settle(50); }); expect(w.asked).toBe(2); expect(r.result.current.outWaits).toBe(true);
    sellPart(0n); let ok = false; await act(async () => { ok = await r.result.current.close(P, 100); }); expect(ok).toBe(true); w.sign[1]!();
  });
  it("refused because the rest needs more behind it: said so, and not as an order", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); sellPart(75n * U); windows(() => { throw lacks(1025); }); await act(async () => { await r.result.current.close(P, 25); });
    expect(r.result.current.status!.text).toBe(`${STAYS_BEHIND} ${partStays(12_500n * U)}`);
  });
});

it.each([[119, KEPT], [1043, KEPT_OPEN]])("the money goes alone after %s: why the account stays is said as it is", async (code, words) => {
  const r = await start({ size: 0n, equity: 500n * U, seq: 1n }); windows((_, p) => { if (p.closes) throw lacks(code); }); await act(async () => { await r.result.current.leave(); });
  expect(r.result.current.status!.text).toBe(`$500.00 went to your wallet. ${words}`);
});
