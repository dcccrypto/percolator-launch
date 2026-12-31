// @vitest-environment happy-dom
/** An opening order and a payment to the wallet: the same answer on every page and box of a wallet and market. The desk is the real one; the chain, the servers and the planner are stand-ins (as f47-payout.test.tsx). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), seatOrder: vi.fn(), planLeave: vi.fn(), planEnter: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => m.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planLeave: (...a: unknown[]) => m.planLeave(...a), planEnter: (...a: unknown[]) => m.planEnter(...a) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => KEY, put: async () => {}, make: async () => KEY, drop: async () => {} }) }));
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { MONEY_ASKED, MONEY_GOING, MONEY_UNCLEAR, STAYS_HERE, WALLET_SILENT } from "@/lib/engine/addons/seat/words";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = fixtureLimits.market.markPrice;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
/** what the chain holds; a read of it gives what it holds now */
let chain: { size: bigint; equity: bigint; seq: bigint; short?: boolean };
const start = async (first: typeof chain, more: object = {}, after: () => Promise<unknown> = async () => {}, status: () => Promise<{ value: object | null }> = async () => ({ value: { slot: 101 } })) => {
  chain = first; const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() }, portfolio = k();
  const view = () => ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n }], portfolio },
    account: { equity: chain.equity, capital: chain.equity, lockedMargin: 0n, positions: chain.size ? [{ side: chain.short ? "short" : "long", size: chain.size, notional: (chain.size * P) / U, pnl: 0n }] : [] }, slot: 100n, at: Date.now() });
  m.readPool.mockImplementation(async () => ({ pool, cfg: {} })); m.readSeatView.mockImplementation(async () => view());
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  m.wallet = { publicKey: me, signTransaction: async (t: unknown) => t };
  const ctx = { conn: { getSignatureStatus: () => status() }, dep: { risk: { program }, orderServers: ["ws://f47"] } } as never, item = { riskCfg: cfg, bySeat: true, seat: view(), official: true, asset: "NEET", markPrice: P, limitsInput: fixtureLimits, ...more } as never;
  /** one more page or box for the same wallet and market */
  const desk = async () => { const r = renderHook(() => useSeat(ctx, item, after), { wrapper: wrap }); await waitFor(() => expect(r.result.current.view).toBeTruthy()); await waitFor(() => expect(r.result.current.knows).toBe(true)); return r; };
  return Object.assign(await desk(), { desk });
};
const fills = (after: Partial<typeof chain>) => m.seatOrder.mockImplementation(async (_: unknown, v: unknown, w: { qty: bigint }, say: (s: object) => void) => { chain = { ...chain, seq: chain.seq + 1n, ...after }; const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
const asked = () => m.planLeave.mock.calls.map((c) => { const { held, amount } = c[0] as { held?: bigint; amount?: bigint }; return { held, amount }; });
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); m.planLeave.mockImplementation(async (a: { amount?: bigint }) => ({ closes: a.amount === undefined, amount: a.amount ?? chain.equity })); m.planEnter.mockResolvedValue({}); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => ({ signature: "out", plan: await plan() })); });
afterEach(cleanup);
type R = Awaited<ReturnType<typeof start>>;
const door = () => { let open!: () => void; const p = new Promise<void>((x) => { open = x; }); return { p, open }; }, tick = (ms = 60) => new Promise((x) => setTimeout(x, ms));
/** every pay-out asks the wallet as the app does; `plan`: before that, `land`: after the wallet has answered, `fails`: how it ends */
const payouts = (doors: { plan?: Promise<void>; land?: Promise<void>; fails?: Error }[] = [], byItself = false, signed: unknown = {}) => { const w = { asked: 0, out: 0 }; let n = 0;
  m.runPlan.mockImplementation(async (d: { wallet: Record<string, (t: unknown) => Promise<unknown>> }, _: string, make: () => Promise<{ amount?: bigint }>) => { const x = doors[n++] ?? {}, p = await make(); await x.plan; w.asked++; await d.wallet[byItself ? "signAndSendTransaction" : "signTransaction"]!(signed); w.out++; await x.land; if (x.fails) throw x.fails; chain = { ...chain, equity: chain.equity - (p.amount ?? chain.equity) }; return { signature: "out", plan: p }; }); return w; };
const UNSURE = new Error("Confirmation timeout: your wallet did not say whether this transaction was sent, so it may still land.");
const buy = (r: R) => act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false } as never); });
const orders = () => m.seatOrder.mock.calls.filter((c) => !(c[2] as { reduceOnly: boolean }).reduceOnly).length;
const open = () => start({ size: 0n, equity: 1_000n * U, seq: 1n });
const withPosition = () => start({ size: 100n * U, equity: 100_000n * U, seq: 1n });
/** presses "Send to wallet" and waits until the wallet is asked; the press is handed back in a box, so that nothing waits for it */
const sends = async (r: R, w: { asked: number }) => { const o: { press?: Promise<unknown> } = {}; await act(async () => { o.press = r.result.current.leave(); await waitFor(() => expect(w.asked).toBe(1)); await tick(); }); return o; };
const close = async (r: R, w: { asked: number }) => { const o: { press?: Promise<unknown> } = {}; await act(async () => { o.press = r.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(w.asked).toBe(1)); await tick(); }); return o; };
const byItself = (r: R, answer: () => Promise<Uint8Array>) => { m.wallet = { ...(m.wallet as object), signTransaction: undefined, signAndSendTransaction: answer }; r.rerender(); };

describe("an order and a payment to the wallet that was asked on another page or box", () => {
  it("\"Send to wallet\" signed and not confirmed: no order opens elsewhere until it has landed", async () => {
    const land = door(), a = await open(), b = await a.desk(), w = payouts([{ land: land.p }]); fills({ size: 10n * U }); const one = await sends(a, w);
    await buy(b); expect(orders()).toBe(0); expect(b.result.current.status).toMatchObject({ tone: "bad", moved: false, text: MONEY_GOING, aside: "buy" });
    await act(async () => { land.open(); await one.press; }); await buy(b); expect(orders()).toBe(1);
  }, 20_000);
  it("the same for the payment that follows a close, after its page is gone", async () => {
    const land = door(), a = await withPosition(), b = await a.desk(), w = payouts([{ land: land.p }]); fills({ size: 0n }); const one = await close(a, w); a.unmount();
    await buy(b); expect(orders()).toBe(0); expect(b.result.current.status!.text).toBe(MONEY_GOING);
    await act(async () => { land.open(); await one.press; }); await buy(b); expect(orders()).toBe(1);
  }, 20_000);
  it("its wallet window is still open: no order", async () => {
    const sign = door(), a = await open(), b = await a.desk(), w = payouts(); m.wallet = { ...(m.wallet as object), signTransaction: async (t: unknown) => { await sign.p; return t; } }; a.rerender(); b.rerender(); fills({ size: 10n * U }); const one = await sends(a, w);
    await buy(b); expect(orders()).toBe(0); expect(b.result.current.status!.text).toBe(MONEY_ASKED); await act(async () => { sign.open(); await one.press; });
  }, 20_000);
  it("the page of an unsigned payment is gone: nothing of it can be sent, so the order opens", async () => {
    const sign = door(), a = await open(), b = await a.desk(), w = payouts(); m.wallet = { ...(m.wallet as object), signTransaction: async (t: unknown) => { await sign.p; return t; } }; a.rerender(); b.rerender(); fills({ size: 10n * U }); const one = await sends(a, w); a.unmount();
    await buy(b); expect(orders()).toBe(1); await act(async () => { sign.open(); await one.press; }); expect(w.out).toBe(0);
  }, 20_000);
  it("an unsigned payment whose page was left and is shown again: after an order it is not sent, whatever is signed then", async () => {
    const sign = door(), a = await open(), b = await a.desk(), w = payouts(); m.wallet = { ...(m.wallet as object), signTransaction: async (t: unknown) => { await sign.p; return t; } }; a.rerender(); b.rerender(); fills({ size: 10n * U }); const one = await sends(a, w), here = location.pathname;
    history.pushState({}, "", "/another"); await buy(b); expect(orders()).toBe(1); history.pushState({}, "", here);
    await act(async () => { sign.open(); await one.press; }); expect(w.out).toBe(0); expect(a.result.current.busy).toBeNull(); expect(a.result.current.status).toMatchObject({ tone: "good", text: STAYS_HERE });
  }, 20_000);
  it("a close that stands on another page or box is not held up", async () => {
    const land = door(), a = await withPosition(), b = await a.desk(), w = payouts([{ land: land.p }]); const one = await sends(a, w); fills({ size: 0n });
    await act(async () => { void b.result.current.close(P, 100); await tick(200); }); expect(m.seatOrder).toHaveBeenCalledTimes(1); await act(async () => { land.open(); await one.press; });
  }, 20_000);
  it("the payment that follows a close is not asked yet: the order goes first and the money stays, as on one page", async () => {
    const plan = door(), a = await withPosition(), b = await a.desk(), w = payouts([{ plan: plan.p }]); fills({ size: 0n }); let one!: Promise<unknown>; await act(async () => { one = a.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(m.planLeave).toHaveBeenCalledTimes(1)); });
    await buy(b); expect(orders()).toBe(1); await act(async () => { plan.open(); await one; }); expect(w.asked).toBe(1); expect(w.out).toBe(0); expect(a.result.current.busy).toBeNull(); expect(a.result.current.status).toMatchObject({ tone: "good", text: `Closed. ${STAYS_HERE}` });
  }, 20_000);
  it("an order pressed elsewhere while a close is still being filled: no payment follows that close", async () => {
    const out = door(), a = await withPosition(), b = await a.desk(), w = payouts(); m.seatOrder.mockImplementation(async (_: unknown, __: unknown, o: { qty: bigint; reduceOnly: boolean }, say: (s: object) => void) => { if (o.reduceOnly) await out.p; chain = { ...chain, seq: chain.seq + 1n, size: o.reduceOnly ? 0n : o.qty }; const fill = { sig: "f", px: P, qty: o.qty, slot: 102n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
    let one!: Promise<unknown>; await act(async () => { one = a.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(m.seatOrder).toHaveBeenCalledTimes(1)); });
    await buy(b); expect(orders()).toBe(1); await act(async () => { out.open(); await one; }); expect(w.asked).toBe(0); expect(a.result.current.busy).toBeNull(); expect(a.result.current.status).toMatchObject({ tone: "good", text: `Closed. ${STAYS_HERE}` });
  }, 20_000);
});

describe("an order after a payment whose answer got lost", () => {
  it("no order on either page while it can still land; two minutes later it goes", async () => {
    const a = await open(), b = await a.desk(), w = payouts([{ fails: UNSURE }]); fills({ size: 10n * U }); const one = await sends(a, w); await act(async () => { await one.press; });
    await buy(a); await buy(b); expect(orders()).toBe(0); expect(a.result.current.status!.text).toBe(MONEY_UNCLEAR); expect(b.result.current.status!.text).toBe(MONEY_UNCLEAR);
    const t = Date.now(); vi.spyOn(Date, "now").mockReturnValue(t + 110_000); await buy(b); expect(orders()).toBe(0); vi.spyOn(Date, "now").mockReturnValue(t + 121_000); await buy(b); vi.mocked(Date.now).mockRestore(); expect(orders()).toBe(1);
  }, 20_000);
  it("its signature is known and the chain has it: the order goes at once", async () => {
    let said: object | null = null; const a = await start({ size: 0n, equity: 1_000n * U, seq: 1n }, {}, async () => {}, async () => ({ value: said })), w = payouts([{ fails: UNSURE }], false, { signature: new Uint8Array(64).fill(3) }); fills({ size: 10n * U }); const one = await sends(a, w); await act(async () => { await one.press; });
    await buy(a); expect(orders()).toBe(0); said = { slot: 101, confirmationStatus: "processed", err: null }; await buy(a); expect(orders()).toBe(0); said = { slot: 101, confirmationStatus: "confirmed", err: null }; await buy(a); expect(orders()).toBe(1);
  }, 20_000);
});

describe("a wallet that never answers a payment", () => {
  const never = () => new Promise<never>(() => {});
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());
  it("asked to sign: after two minutes the press ends, says that nothing was sent, and an order opens", async () => {
    const a = await open(), w = payouts(); m.wallet = { ...(m.wallet as object), signTransaction: never }; a.rerender(); fills({ size: 10n * U }); const one = await sends(a, w);
    await later(121_000); await act(async () => { await one.press; }); expect(a.result.current.busy).toBeNull(); expect(a.result.current.status!.text).toContain(WALLET_SILENT); expect(w.out).toBe(0);
    await buy(a); expect(orders()).toBe(1);
  }, 20_000);
  it("asked to send it itself: after two minutes it is said that it may still land, and an order opens", async () => {
    const a = await open(), w = payouts([], true); byItself(a, never); fills({ size: 10n * U }); const one = await sends(a, w);
    await later(121_000); await act(async () => { await one.press; }); expect(a.result.current.busy).toBeNull(); expect(a.result.current.status!.text).toContain("may still land");
    await buy(a); expect(orders()).toBe(1);
  }, 20_000);
  it("a close took the place of its payment: an order opens after two minutes", async () => {
    const a = await withPosition(), w = payouts([], true); let asks = 0; byItself(a, () => (asks++ ? Promise.resolve(new Uint8Array(64).fill(7)) : never())); fills({ size: 50n * U }); await act(async () => { void a.result.current.trade({ buys: false, qty: 50n * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(w.asked).toBe(1)); await tick(); });
    fills({ size: 0n }); await act(async () => { await a.result.current.trade({ buys: false, qty: 50n * U, worst: P, reduceOnly: true } as never); });
    await buy(a); expect(orders()).toBe(0); expect(a.result.current.status!.text).toBe(MONEY_ASKED); await later(121_000); fills({ size: 10n * U }); await buy(a); expect(orders()).toBe(1);
  }, 20_000);
});
