// @vitest-environment happy-dom
/** Pack A, round 5, 2 (27 Dec), on the page: the real desk (useSeat) with stand-ins for the chain, the servers and the wallet. The rest of a position can be closed from the moment a part is closed: while the page
 *  reads what goes to the wallet, while the wallet's window stands, and while the network has not confirmed what was signed (a dropped transaction takes a minute and a half). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), seatOrder: vi.fn(), planLeave: vi.fn(), planEnter: vi.fn(), planSettleClose: vi.fn(), seatAfter: vi.fn(), rules: null as unknown, ahead: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a), seatAfter: (...a: unknown[]) => m.seatAfter(...a) }));
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), limitsOfSeat: () => m.rules }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => m.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planLeave: (...a: unknown[]) => m.planLeave(...a), planEnter: (...a: unknown[]) => m.planEnter(...a), planSettleClose: (...a: unknown[]) => m.planSettleClose(...a) }));
/** what the page works out from the fill (after-fill.ts, on real state in packc5-1227.it): the position as it is then */
/** what the page asks of a pay-out whose answer got lost */
const asked: PaidFrom[][] = [];
vi.mock("@/lib/engine/addons/seat/payout", async (o) => { const real = await o<typeof import("@/lib/engine/addons/seat/payout")>(); return { ...real, wentOut: (...a: Parameters<typeof real.wentOut>) => { asked.push([a[0][0]!.book, a[1]]); return real.wentOut(...a); } }; });
vi.mock("@/lib/engine/addons/seat/after-fill", async (o) => ({ ...(await o<object>()), afterFill: (_: unknown, v: { seat: { seq: bigint } }) => (m.ahead ? { ...(m.ahead as () => object)(), ahead: true, seat: { ...v.seat, seq: v.seat.seq + 1n } } : null) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => KEY, put: async () => {}, make: async () => KEY, drop: async () => {} }) }));
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { useSeat, type SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import type { PaidFrom } from "@/lib/engine/addons/seat/payout";
import { ASKED, EARLIER_WAITS, KEPT, KEPT_OPEN, MONEY_UNCLEAR, STAYS_BEHIND, earlierLost, earlierStays, partStays } from "@/lib/engine/addons/seat/words";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = F.market.markPrice, at = k();
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
let chain: { size: bigint; equity: bigint; seq: bigint; short?: boolean; asked?: boolean };
const start = async (first: typeof chain, /** null: the node does not name the slot of a transaction */ named: number | null = 101) => {
  chain = first; const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() }, portfolio = k();
  const view = () => ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: !!chain.asked, forced: false, askSlot: 0n, ownSlot: 20n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n, end: 1n << 60n, place: 0 }], portfolio },
    account: { equity: chain.equity, capital: chain.equity, lockedMargin: 0n, positions: chain.size ? [{ side: chain.short ? "short" : "long", size: chain.size, notional: (chain.size * P) / U, pnl: 0n }] : [] }, slot: 100n, at: Date.now() });
  m.ahead = view; m.readPool.mockImplementation(async () => ({ pool, cfg: {} })); m.readSeatView.mockImplementation(async () => view());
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
const windows = (answers: (n: number, plan: { closes: boolean }) => void) => { let n = 0; m.planLeave.mockImplementation(async (a: { amount?: bigint; stays?: boolean }) => ({ closes: a.amount === undefined && !a.stays, amount: a.amount ?? chain.equity, ...(a.stays ? { kept: true } : {}) })); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<{ closes: boolean }>) => { const p = await plan(); answers(++n, p); return { signature: "out", plan: p }; }); return () => n; };


type At = "read" | "sign" | "confirm" | "none";
const scene = async (stuck: At, equity = 50_000n * U, ahead = true) => {
  const r = await start({ size: 100n * U, equity, seq: 1n }); if (!ahead) m.ahead = null; let go = () => {}; const held = new Promise<void>((ok) => { go = ok; }); let n = 0; const paid: bigint[] = [];
  m.wallet = { ...(m.wallet as object), signTransaction: async () => { if (n++ === 0 && stuck === "sign") await held; return {}; } }; r.rerender(); let sends = 0;
  m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({}); if (sends++ === 0 && stuck === "confirm") await held; paid.push(p.amount); return { signature: "out", plan: p }; });
  if (stuck === "read") { const real = m.readSeatView.getMockImplementation()!; let slow = true; m.readSeatView.mockImplementation(async (...a: unknown[]) => { const v = await real(...a); await settle(60); if (slow && r.result.current.busy === "withdraw") { await held; slow = false; } return v; }); }
  fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
  if (stuck === "read") expect(r.result.current.busy).toBe("withdraw");
  const before = m.seatOrder.mock.calls.length; fills({ size: 0n }); await act(async () => { void r.result.current.close(P, 100); await settle(600); if (stuck === "read") { go(); await settle(1_200); } });
  const orders = m.seatOrder.mock.calls.length - before; go(); await act(async () => { await settle(200); }); return { orders, open: chain.size, paid, busy: r.result.current.busy, said: r.result.current.status?.text };
};
describe("the rest of a position while the pay-out of a part is out", () => {
  it.each<At>(["none", "sign", "confirm", "read"])("stuck at: %s", async (at_) => { const x = await scene(at_); expect(x).toMatchObject({ orders: 1, open: 0n, busy: null }); expect(x.paid.length).toBe(at_ === "none" || at_ === "confirm" ? 2 : 1); });
  it("the same when nothing of the part can go out: all of it stands behind the rest", async () => { m.rules = { ...F, cfg: { ...F.cfg, ceilX100: 100n, lLaunch: 100n } }; expect(await scene("read", 100n * U)).toMatchObject({ orders: 1, open: 0n, busy: null }); });
  it("the same when the page could not work the fill out", async () => { expect(await scene("read", 50_000n * U, false)).toMatchObject({ orders: 1, open: 0n, busy: null }); });
  it.each([true, false])("the first pay-out is signed and on chain already (%s), its confirmation comes late, a second part is closed: its share is reckoned after the first, and no word says that money is here which is on its way", async (landed) => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; }), paid: bigint[] = [], words: string[] = []; let n = 0;
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({}); const first = n++ === 0; if (first && !landed) await held; chain = { ...chain, equity: chain.equity - p.amount }; if (first && landed) await held; paid.push(p.amount); return { signature: "out", plan: p }; });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    fills({ size: 56_250_000n }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 150; i++) { await act(async () => { await settle(10); }); words.push(r.result.current.status?.text ?? ""); }
    expect(m.seatOrder).toHaveBeenCalledTimes(2); expect(words.at(-1)).toContain("still confirming"); expect(words.some((t) => /stands behind/.test(t))).toBe(false);
    go(); await act(async () => { await settle(1_500); }); expect(paid).toEqual([12_500n * U, 9_375n * U]); expect(r.result.current.status?.text).toBe("$9,375.00 went to your wallet."); expect(r.result.current.busy).toBeNull();
  });
  // council D of 27 Dec, 6: $12,500 is in the wallet and only the answer got lost
  it.each([true, false])("the first pay-out's answer gets lost while a second part is closed (it is on chain: %s): the second share is reckoned from what is there, and only money that is there is named", async (landed) => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; }), paid: bigint[] = []; let n = 0;
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({}); const first = n++ === 0; if (!first || landed) chain = { ...chain, equity: chain.equity - p.amount }; if (first) { await held; throw new Error("Confirmation timeout: the transaction may still land."); } paid.push(p.amount); return { signature: "out", plan: p }; });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    fills({ size: 56_250_000n }); await act(async () => { void r.result.current.close(P, 25); }); await act(async () => { await settle(600); }); go(); await act(async () => { await settle(1_500); });
    expect(paid).toEqual([9_375n * U]); expect(r.result.current.status?.text).toBe(landed ? "$9,375.00 went to your wallet." : `$9,375.00 went to your wallet. ${earlierStays(12_500n * U)}`); expect(r.result.current.busy).toBeNull();
    // it is told at which prices this page has closed what, before and after
    const [book, now] = asked.at(-1)!; expect(now.filled!.qty - book.filled!.qty).toBe(18_750_000n); expect(now.filled!.value - book.filled!.value).toBe(18_750_000n * P);
  });
  it("the first pay-out's answer got lost, then an order that is not let go: what the page knows of that money stays", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; });
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({}); chain = { ...chain, equity: chain.equity - p.amount }; await held; throw new Error("Confirmation timeout: the transaction may still land."); });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    const busy = "The price servers are busy."; m.seatOrder.mockImplementation(async () => ({ kind: "refused", why: "busy", text: busy })); await act(async () => { await r.result.current.close(P, 25); }); go(); await act(async () => { await settle(300); });
    const orders = m.seatOrder.mock.calls.length; await act(async () => { await r.result.current.trade({ buys: true, qty: 25n * U, worst: 2n * P }); }); expect(m.seatOrder.mock.calls.length).toBe(orders); expect(r.result.current.status!.text).toBe(MONEY_UNCLEAR);
    await act(async () => { await r.result.current.close(P, 25); }); expect(r.result.current.status!.text).toBe(`${busy} ${earlierLost(12_500n * U)}`);
  }, 30_000);
  // outside attack of 27 Dec, P1: $12,500 was in the wallet, and the page said that it stands behind the position
  it.each([["a close that is refused", false], ["a close that is asked on the chain", true]])("the first pay-out's answer got lost, then %s: nobody is told that this money is still here, nor that it went", async (_, ask) => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; }); let n = 0;
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { if (n++) { chain = { ...chain, asked: true }; return { signature: "ask", plan: {} }; } const p = await plan(); await d.wallet.signTransaction({}); chain = { ...chain, equity: chain.equity - p.amount }; await held; throw new Error("Confirmation timeout: the transaction may still land."); });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    const busy = "The price servers are busy."; m.seatOrder.mockImplementation(async () => ({ kind: "refused", why: "busy", text: busy })); await act(async () => { await r.result.current.close(P, 25); }); expect(r.result.current.status!.text).toBe(busy); go(); await act(async () => { await settle(300); });
    await act(async () => { await (ask ? r.result.current.askClose(P) : r.result.current.close(P, 25)); }); expect(r.result.current.status!.text).toBe(`${ask ? ASKED : busy} ${earlierLost(12_500n * U)}`); expect(earlierLost(12_500n * U)).not.toMatch(/stands behind/);
    if (!ask) { await act(async () => { await r.result.current.close(P, 25); }); expect(r.result.current.status!.text).toBe(busy); } // once
  });
  it.each(["put on", "sent to the wallet"])("a pay-out's answer got lost, then money was %s: a later part whose pay-out was never signed is money that is here", async (then) => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; }); let n = 0;
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({ signature: new Uint8Array(64).fill(3) }); chain = { ...chain, equity: chain.equity - p.amount }; if (n++ === 0) { await held; throw new Error("Confirmation timeout: the transaction may still land."); } return { signature: "out", plan: p }; });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    const refuse = () => m.seatOrder.mockImplementation(async () => ({ kind: "refused", why: "busy", text: "BUSY." })); refuse(); await act(async () => { await r.result.current.close(P, 25); }); go(); await act(async () => { await settle(300); });
    if (then === "put on") { fills({ size: 100n * U }); await act(async () => { await r.result.current.trade({ buys: true, qty: 25n * U, worst: 2n * P }); }); } else await act(async () => { expect(await r.result.current.leave(100n * U)).toBe(true); }); await act(async () => { await settle(300); });
    let slow = true; const read = m.readSeatView.getMockImplementation()!; m.readSeatView.mockImplementation(async (...a: unknown[]) => { const v = await read(...a); await settle(60); while (slow && r.result.current.busy === "withdraw") await settle(20); return v; });
    fills({ size: then === "put on" ? 75n * U : 56_250_000n }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); }); refuse(); await act(async () => { void r.result.current.close(P, 25); await settle(200); }); slow = false; for (let i = 0; i < 20; i++) await act(async () => { await settle(80); });
    expect(r.result.current.status?.text).toBe(`BUSY. ${earlierStays(then === "put on" ? 9_375n * U : 9_350n * U)}`);
  }, 30_000);
  it("a close is asked for while the first pay-out is signed and not confirmed: its money is not named as waiting here", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; }); let n = 0;
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { if (n++) { chain = { ...chain, asked: true }; return { signature: "ask", plan: {} }; } const p = await plan(); await d.wallet.signTransaction({}); await held; return { signature: "out", plan: p }; });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    await act(async () => { await r.result.current.askClose(P); }); await act(async () => { await settle(50); }); /* the page says the ask itself; a status beside it would only name the money */ expect(r.result.current.view!.seat.asked).toBe(true); expect(r.result.current.status).toBeNull(); go(); await act(async () => { await settle(300); });
  });
  it("the rest is refused while the first pay-out is not confirmed yet: when that one lands, the refusal keeps the last word", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); let go = () => {}; const held = new Promise<void>((ok) => { go = ok; });
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ amount: bigint }>) => { const p = await plan(); await d.wallet.signTransaction({}); await held; return { signature: "out", plan: p }; });
    fills({ size: 75n * U }); await act(async () => { void r.result.current.close(P, 25); }); for (let i = 0; i < 60; i++) await act(async () => { await settle(10); });
    m.seatOrder.mockImplementation(async () => ({ kind: "refused", why: "limit", text: "Price moved past your limit." })); await act(async () => { void r.result.current.close(P, 100); await settle(600); });
    const red = r.result.current.status; expect(red).toMatchObject({ tone: "bad", text: expect.stringContaining("Price moved past your limit.") }); expect(red!.text).not.toContain("behind"); go(); await act(async () => { await settle(600); }); expect(r.result.current.status).toEqual(red); expect(r.result.current.busy).toBeNull(); expect(chain.size).toBe(75n * U);
  });
  it("a close that comes later is not held up by a pay-out that is long over", async () => { const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); for (const left of [75n, 50n, 0n]) { fills({ size: left * U }); await act(async () => { await r.result.current.close(P, left ? 25 : 100); }); } expect(chain.size).toBe(0n); expect(r.result.current.outWaits).toBeFalsy(); });
});
describe("an order on money that is here already, without a window of the wallet (pack C, round 4, 4)", () => {
  const open = (r: { result: { current: SeatDesk } }) => act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: 2n * P, reduceOnly: false, of: 1_000n * U }); });
  it("the money left from another tab a moment ago: no order goes out", async () => { const r = await start({ size: 0n, equity: 1_000n * U, seq: 1n }); fills({ size: 10n * U }); chain = { ...chain, equity: 50n * U }; await open(r); expect(m.seatOrder).not.toHaveBeenCalled(); expect(r.result.current.status?.text).toContain("Less of your money here counts for an order than when you pressed"); });
  it("the money is there: it goes out", async () => { const r = await start({ size: 0n, equity: 1_000n * U, seq: 1n }); fills({ size: 10n * U }); await open(r); expect(m.seatOrder).toHaveBeenCalledTimes(1); });
});
