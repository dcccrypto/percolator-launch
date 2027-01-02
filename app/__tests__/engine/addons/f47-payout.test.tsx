// @vitest-environment happy-dom
/**
 * F47: one press closes, and the money goes on to the wallet. The close is filled whatever becomes of the wallet's window; the amount is the chain's own after the fill; what is not signed is said to wait.
 * The desk is the real one here; the chain, the servers and the wallet's planner are stand-ins. The same rules on the real programs: audit-wave/f47-money.it.test.ts.
 */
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
import { CLOSE_HELD, useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { payOut } from "@/lib/engine/addons/seat/payout";
import { freeOf } from "@/lib/engine/addons/seat/free";
import { CLOSED_STAYS, MONEY_ASKED, MONEY_BEHIND, MONEY_GOING, MONEY_WAITS, STAYS_HERE, partStays } from "@/lib/engine/addons/seat/words";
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
  const r = renderHook(() => useSeat(ctx, item, after), { wrapper: wrap }); await waitFor(() => expect(r.result.current.view).toBeTruthy()); await waitFor(() => expect(r.result.current.knows).toBe(true)); return r;
};
const fills = (after: Partial<typeof chain>) => m.seatOrder.mockImplementation(async (_: unknown, v: unknown, w: { qty: bigint }, say: (s: object) => void) => { chain = { ...chain, seq: chain.seq + 1n, ...after }; const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
const asked = () => m.planLeave.mock.calls.map((c) => { const { held, amount } = c[0] as { held?: bigint; amount?: bigint }; return { held, amount }; });
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); m.planLeave.mockImplementation(async (a: { amount?: bigint }) => ({ closes: a.amount === undefined, amount: a.amount ?? chain.equity })); m.planEnter.mockResolvedValue({}); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => ({ signature: "out", plan: await plan() })); });
afterEach(cleanup);
type R = Awaited<ReturnType<typeof start>>;
const reduce = (r: R, qty: bigint) => act(async () => { await r.result.current.trade({ buys: !!chain.short, qty, worst: P, reduceOnly: true } as never); });

describe("after a close the money goes to the wallet", () => {
  it("all of it: one request to the wallet, for everything, with nothing held, and the page says what went", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); fills({ size: 0n, equity: 78_340_000n }); await reduce(r, 100n * U);
    expect(m.seatOrder).toHaveBeenCalledTimes(1); expect(asked()).toEqual([{ held: 0n, amount: undefined }]); expect(r.result.current.status).toMatchObject({ tone: "good", text: "$78.34 went to your wallet." });
  });
  it("a part: its share of the money and what is still held, to the cent below; the browser's key is never asked", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); fills({ size: 75n * U, equity: 50_000_037_777n }); await reduce(r, 25n * U);
    expect(asked()).toEqual([{ held: 75n * U, amount: 12_500_000_000n }]); expect(r.result.current.status!.tone).toBe("good");
  });
  it("a short: what is held has its sign", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n, short: true }); fills({ size: 50n * U, equity: 50_000n * U }); await reduce(r, 50n * U); expect(asked()).toEqual([{ held: -50n * U, amount: 25_000n * U }]);
  });
  it("the wallet is asked for what the chain holds after the fill, and waits until it shows the fill", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); let n = 0; const now = m.readSeatView.getMockImplementation()!;
    m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { setTimeout(() => { chain = { ...chain, size: 0n, equity: 70n * U, seq: 2n }; }, 900); m.readSeatView.mockImplementation(async (...a: unknown[]) => { n++; return now(...a); }); const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
    await reduce(r, 100n * U); expect(n).toBeGreaterThan(1); expect(asked()).toEqual([{ held: 0n, amount: undefined }]); expect(r.result.current.status!.text).toBe("$70.00 went to your wallet.");
  });
  it("the wallet's window closed: the close stands, the press counts as done, and the page says where the money is", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); fills({ size: 0n }); m.runPlan.mockRejectedValue(new Error("User rejected the request.")); let ok = false; await act(async () => { ok = await r.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); });
    expect(ok).toBe(true); expect(r.result.current.status!.tone).toBe("bad"); expect(r.result.current.status!.text.endsWith(STAYS_HERE)).toBe(true);
  });
  it("nothing of a part can go: no window opens, and it is said why", async () => {
    const r = await start({ size: 100n * U, equity: 5n * U, seq: 1n }); fills({ size: 99_990_000n }); await reduce(r, 10_000n); expect(m.planLeave).not.toHaveBeenCalled(); expect(r.result.current.status).toMatchObject({ tone: "good", text: "All of the money here stays behind what is still open." });
  });
  it("a part, and the market's limits are not known: nothing is asked for and nothing is claimed about the amount", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }, { limitsInput: null }); fills({ size: 50n * U }); await reduce(r, 50n * U); expect(m.planLeave).not.toHaveBeenCalled(); expect(r.result.current.status).toMatchObject({ tone: "bad", text: `How much can go to your wallet could not be read. ${partStays()}` });
  });
  it("a close that did not fill asks the wallet for nothing", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); m.seatOrder.mockResolvedValue({ kind: "refused", why: "price", text: "The price moved." }); await reduce(r, 100n * U); expect(m.planLeave).not.toHaveBeenCalled(); expect(r.result.current.status!.text).toBe("The price moved.");
  });
  it("the page was left while the close was out: it fills, and no wallet window opens out of nowhere", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); let go!: () => void; m.seatOrder.mockImplementation(() => new Promise((ok) => { go = () => { chain = { ...chain, size: 0n, seq: 2n }; ok({ kind: "filled", fill: { sig: "f", px: P, qty: 100n * U, slot: 101n } }); }; }));
    let done!: Promise<unknown>; act(() => { done = r.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); }); await waitFor(() => expect(m.seatOrder).toHaveBeenCalled()); r.unmount(); go(); await done; await new Promise((x) => setTimeout(x, 100)); expect(m.planLeave).not.toHaveBeenCalled(); expect(m.runPlan).not.toHaveBeenCalled();
  });
  it("the page knows at once that the account is closed: the next press makes a new one with its whole amount, and no read is older than the pay-out", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }), reads = m.readSeatView.getMockImplementation()!; let gone = false; fills({ size: 0n });
    m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); gone = true; return { signature: "out", plan: p }; });
    m.readSeatView.mockImplementation(async (...a: unknown[]) => (gone && a[3] !== undefined ? null : reads(...a))); // a node's copy from before it still has the account; only a read from that slot on has not
    await reduce(r, 100n * U); expect(r.result.current.view).toBeNull(); expect(m.readSeatView.mock.calls.at(-1)![3]).toBe(101n); expect(r.result.current.view).toBeNull();
    m.seatOrder.mockClear(); m.planEnter.mockClear(); m.readSeatView.mockImplementation(reads); fills({ size: 10n * U }); await act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false } as never, { amount: 50n * U }); }); expect(m.planEnter.mock.calls[0]![0]).toMatchObject({ amount: 50n * U }); expect(m.seatOrder).toHaveBeenCalledTimes(1);
  });
  it("a press that counted on an account that is gone: nothing goes out, the right reason is said, and the page then shows no account", async () => {
    const r = await start({ size: 0n, equity: 80n * U, seq: 1n }); m.readSeatView.mockResolvedValue(null); vi.spyOn(Date, "now").mockReturnValue(Date.now() + 60_000); // too old to be known: the press reads
    await act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false } as never); }); vi.mocked(Date.now).mockRestore(); expect(m.seatOrder).not.toHaveBeenCalled();
    expect(r.result.current.status).toMatchObject({ tone: "bad", moved: false, text: "Your account here is closed by now, so nothing was sent. Press again." }); expect(r.result.current.view).toBeNull();
  });
  it("the page's own reads after the close are slow: the wallet is asked before they are in, once, for the chain's amount; the press ends when they are", async () => {
    let read!: () => void, reads = 0; const slow = new Promise<void>((ok) => { read = ok; });
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }, {}, () => (reads++ ? Promise.resolve() : slow)); fills({ size: 0n, equity: 78_340_000n });
    let ended = false, press!: Promise<unknown>; await act(async () => { press = r.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never).then(() => { ended = true; }); await waitFor(() => expect(m.runPlan).toHaveBeenCalledTimes(1)); });
    await waitFor(() => expect(r.result.current.status).toMatchObject({ tone: "good", text: "$78.34 went to your wallet." })); expect(asked()).toEqual([{ held: 0n, amount: undefined }]); expect(ended).toBe(false);
    await act(async () => { read(); await press; }); expect(ended).toBe(true); expect(m.runPlan).toHaveBeenCalledTimes(1);
  });
  it("a close that did not fill, and the page's reads are slow: nothing is asked for, before or after them", async () => {
    let read!: () => void; const slow = new Promise<void>((ok) => { read = ok; }); const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }, {}, () => slow); m.seatOrder.mockResolvedValue({ kind: "refused", why: "price", text: "The price moved." });
    let press!: Promise<unknown>; await act(async () => { press = r.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(m.seatOrder).toHaveBeenCalled()); }); await act(async () => { read(); await press; }); expect(m.planLeave).not.toHaveBeenCalled();
  });
  it("an order that opens takes nothing out", async () => {
    const r = await start({ size: 0n, equity: 80n * U, seq: 1n }); fills({ size: 10n * U }); await act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false } as never); }); expect(m.seatOrder).toHaveBeenCalledTimes(1); expect(m.planLeave).not.toHaveBeenCalled();
  });
});

describe("the money went in and the order after it did not fill", () => {
  const refused = async (size: bigint) => {
    const r = await start({ size, equity: 80n * U, seq: 1n }); m.runPlan.mockImplementation(async () => { chain = { ...chain, equity: chain.equity + 50n * U }; return { signature: "in", plan: {} }; }); m.seatOrder.mockResolvedValue({ kind: "refused", why: "price", text: "The price moved past your limit. Nothing happened." });
    await act(async () => { await r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false } as never, { amount: 50n * U }); }); return r.result.current.status!;
  };
  it("nothing held: the page never says that nothing happened, but that the money waits", async () => { const s = await refused(0n); expect(s.tone).toBe("bad"); expect(s.text).toBe(`The price moved past your limit. ${MONEY_WAITS}`); });
  it("beside a position: it stands behind that, and no next order uses it", async () => { expect((await refused(10n * U)).text).toBe(`The price moved past your limit. ${MONEY_BEHIND}`); });
});

/** 31 Dec, the quick check of #4276: an order may go before a pay-out that is still being made ready. It may not go before a close, nor count money that a pay-out signed before is about to take away */
describe("a new order, and more than one close or pay-out at a time", () => {
  const door = () => { let open!: () => void; const p = new Promise<void>((x) => { open = x; }); return { p, open }; }, tick = (ms = 60) => new Promise((x) => setTimeout(x, ms));
  const press = (r: R, buys: boolean, qty: bigint, reduceOnly: boolean, first?: object, of?: bigint, done?: (o: string) => void) => r.result.current.trade({ buys, qty, worst: P, reduceOnly, ...(of ? { of } : {}) } as never, first as never, done as never);
  /** each pay-out stops where its doors say: `plan` before the wallet is asked, `land` after it has signed */
  const wallets = (doors: { plan?: Promise<void>; land?: Promise<void>; fails?: Error }[]) => { const w = { signed: 0 }; let n = 0;
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, make: () => Promise<{ amount?: bigint; enter?: bigint }>) => { const x = doors[n++] ?? {}, p = await make(); await x.plan; await d.wallet.signTransaction({}); w.signed++; await x.land; if (x.fails) throw x.fails; chain = { ...chain, equity: chain.equity + (p.enter ?? -p.amount!) }; return { signature: `out${n}`, plan: p }; }); return w; };
  /** a close that stays out until its door opens, and the sizes that the orders were sent with */
  const orders = () => m.seatOrder.mock.calls.map((c) => { const w = c[2] as { reduceOnly: boolean }; return w.reduceOnly ? "close" : "buy"; });
  const held = (d: ReturnType<typeof door>, after: Partial<typeof chain>) => m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { await d.p; chain = { ...chain, seq: chain.seq + 1n, ...after }; const fill = { sig: "late", px: P, qty: w.qty, slot: 102n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
  const mayPress = (r: R) => r.result.current.busy === null || !!r.result.current.yields;
  const signedPart = async (doors: Parameters<typeof wallets>[0]) => { const r = await start({ size: 100n * U, equity: 100_000n * U, seq: 1n }), w = wallets(doors); fills({ size: 50n * U }); let one!: Promise<unknown>; await act(async () => { one = press(r, false, 50n * U, true); await waitFor(() => expect(w.signed).toBe(1)); await tick(); }); return { r, w, one }; };

  it("the pay-out of a part is signed and not confirmed, the rest is closed: no order goes until it has landed, and then the order counts what is left", async () => {
    const land = door(), next = door(), { r, one } = await signedPart([{ land: land.p }, { plan: next.p }]); fills({ size: 0n }); let two!: Promise<unknown>; await act(async () => { two = press(r, false, 50n * U, true); await tick(200); });
    expect(r.result.current.status!.text).toContain("still confirming what went to your wallet before"); expect(mayPress(r)).toBe(false);
    const said: string[] = []; await act(async () => { await press(r, true, 40n * U, false, undefined, 100_000n * U, (o) => said.push(o)); }); expect(orders()).toEqual(["close", "close"]); expect(said).toEqual(["failed"]);
    await act(async () => { land.open(); await one; await waitFor(() => expect(m.planLeave).toHaveBeenCalledTimes(2)); await tick(); }); expect(chain.equity).toBeLessThan(100_000n * U); expect(mayPress(r)).toBe(true); // from here on the second pay-out gives way
    fills({ size: 40n * U }); await act(async () => { await press(r, true, 40n * U, false, undefined, 100_000n * U); }); expect(orders()).toEqual(["close", "close"]); expect(r.result.current.status!.text).toContain("Less of your money here counts");
    await act(async () => { next.open(); await two; }); expect(r.result.current.busy).toBeNull();
  }, 20_000);
  it("the same, and the close of the rest is refused: the order still does not go, and it is said why", async () => {
    const land = door(), { r, one } = await signedPart([{ land: land.p }]); m.seatOrder.mockResolvedValue({ kind: "refused", why: "price", text: "The price moved." }); await act(async () => { await press(r, false, 50n * U, true); });
    fills({ size: 90n * U }); const said: string[] = []; await act(async () => { await press(r, true, 40n * U, false, undefined, undefined, (o) => said.push(o)); });
    expect(orders()).toEqual(["close", "close"]); expect(said).toEqual(["failed"]); expect(r.result.current.busy).toBeNull(); expect(r.result.current.status).toMatchObject({ tone: "bad", text: MONEY_GOING, aside: "buy" });
    await act(async () => { land.open(); await one; }); await act(async () => { await press(r, true, 40n * U, false); }); expect(orders()).toEqual(["close", "close", "buy"]); // once it has landed the next press goes
  }, 20_000);
  it("a close pressed in the instant of a buy that is still going out is not made: it says so in a line of its own, which claims nothing about money", async () => {
    const d = door(), r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); held(d, {}); let one!: Promise<unknown>; const said: string[] = [];
    await act(async () => { one = press(r, true, 10n * U, false); await press(r, false, 10n * U, true, undefined, undefined, (o) => said.push(o)); });
    expect(said).toEqual(["failed"]); expect(r.result.current.status).toMatchObject({ tone: "bad", text: CLOSE_HELD, aside: "close" });
    await act(async () => { d.open(); await one; });
  }, 20_000);
  it("the same, pressed in the moment the rest is filled: the order does not go, and the rest is paid out", async () => {
    const land = door(), { r, w, one } = await signedPart([{ land: land.p }]); let buy!: Promise<unknown>, two!: Promise<unknown>;
    m.seatOrder.mockImplementation(async (_: unknown, __: unknown, o: { qty: bigint; reduceOnly: boolean }, say: (s: object) => void) => { chain = { ...chain, seq: chain.seq + 1n, size: o.reduceOnly ? 0n : o.qty }; const fill = { sig: "f", px: P, qty: o.qty, slot: 102n }; say({ at: "confirmed", fill }); if (o.reduceOnly) { await tick(); buy = press(r, true, 40n * U, false, undefined, 100_000n * U); await tick(); } return { kind: "filled", fill }; });
    await act(async () => { two = press(r, false, 50n * U, true); await tick(300); await buy; }); expect(orders()).toEqual(["close", "close"]);
    await act(async () => { land.open(); await Promise.all([one, two]); }); expect(w.signed).toBe(2); expect(chain).toMatchObject({ size: 0n, equity: 0n }); expect(r.result.current.busy).toBeNull();
  }, 20_000);
  it.each([["an order", undefined], ["a deposit with its order", { amount: 25n * U, of: 25n * U }]])("a part's pay-out is being made ready and the rest is being closed: %s does not go beside that close, and all of the money is paid out", async (_, first) => {
    const plan = door(), out = door(), r = await start({ size: 100n * U, equity: 100_000n * U, seq: 1n }), w = wallets([{ plan: plan.p }]); m.planEnter.mockResolvedValue({ enter: 25n * U }); fills({ size: 50n * U }); let one!: Promise<unknown>, two!: Promise<unknown>;
    await act(async () => { one = press(r, false, 50n * U, true); await waitFor(() => expect(m.planLeave).toHaveBeenCalledTimes(1)); }); expect(mayPress(r)).toBe(true);
    held(out, { size: 0n }); await act(async () => { two = press(r, false, 50n * U, true); await tick(); }); expect(mayPress(r)).toBe(false);
    const said: string[] = []; await act(async () => { void press(r, true, 10n * U, false, first && { ...first, done: (o: string) => said.push(o) }); await tick(200); }); expect(orders()).toEqual(["close", "close"]); expect(m.planEnter).not.toHaveBeenCalled(); if (first) expect(said).toEqual(["failed"]);
    await act(async () => { out.open(); await tick(); plan.open(); await Promise.all([one, two]); }); expect(w.signed).toBe(1); expect(chain).toMatchObject({ size: 0n, equity: 0n }); expect(r.result.current.busy).toBeNull();
  }, 20_000);
  it("three closes: a pay-out that lost its place while it waited for the one before it lets no order past the last close", async () => {
    const land = door(), out = door(), { r, one } = await signedPart([{ land: land.p }]); fills({ size: 25n * U }); let two!: Promise<unknown>, three!: Promise<unknown>; await act(async () => { two = press(r, false, 25n * U, true); await tick(200); });
    held(out, { size: 0n }); await act(async () => { three = press(r, false, 25n * U, true); await tick(); }); expect(mayPress(r)).toBe(false);
    // the first one lands and the second goes on to its read of the chain, which takes a while: it has lost its place all the same
    const slow = door(), reads = m.readSeatView.getMockImplementation()!; m.readSeatView.mockImplementation(async (...a: unknown[]) => { if (a[3] === undefined) await slow.p; return reads(...a); });
    await act(async () => { land.open(); await tick(300); }); expect(orders()).toEqual(["close", "close", "close"]); expect(mayPress(r)).toBe(false);
    await act(async () => { void press(r, true, 10n * U, false); await tick(200); }); expect(orders()).toEqual(["close", "close", "close"]);
    await act(async () => { slow.open(); out.open(); await Promise.all([one, two, three]); }); expect(chain).toMatchObject({ size: 0n, equity: 0n }); expect(r.result.current.busy).toBeNull();
  }, 20_000);
  it("a wallet that sends by itself still has the part's pay-out open while the rest is closed: no order goes, since that money can leave yet", async () => {
    const sign = door(), next = door(), r = await start({ size: 100n * U, equity: 100_000n * U, seq: 1n }); let asks = 0, n = 0; m.wallet = { ...(m.wallet as object), signTransaction: undefined, signAndSendTransaction: async () => { if (!asks++) await sign.p; return new Uint8Array(64).fill(7); } }; r.rerender();
    m.runPlan.mockImplementation(async (d: { wallet: { signAndSendTransaction: (t: unknown) => Promise<unknown> } }, _: string, make: () => Promise<{ amount: bigint }>) => { const mine = n++, p = await make(); if (mine) await next.p; await d.wallet.signAndSendTransaction({}); chain = { ...chain, equity: chain.equity - p.amount }; return { signature: `out${mine}`, plan: p }; });
    fills({ size: 50n * U }); let one!: Promise<unknown>, two!: Promise<unknown>; await act(async () => { one = press(r, false, 50n * U, true); await waitFor(() => expect(asks).toBe(1)); }); fills({ size: 0n }); await act(async () => { two = press(r, false, 50n * U, true); await tick(200); });
    expect(m.planLeave).toHaveBeenCalledTimes(2); expect(mayPress(r)).toBe(false); await act(async () => { void press(r, true, 40n * U, false, undefined, 100_000n * U); await tick(200); }); expect(orders()).toEqual(["close", "close"]);
    await act(async () => { sign.open(); next.open(); await Promise.all([one, two]); }); expect(r.result.current.busy).toBeNull(); expect(chain.size).toBe(0n);
  }, 20_000);
  it("a wallet that sends by itself, and the close of the rest is refused: the part's pay-out is still open, so no order goes until the wallet has answered", async () => {
    const sign = door(), r = await start({ size: 100n * U, equity: 100_000n * U, seq: 1n }); let asks = 0; m.wallet = { ...(m.wallet as object), signTransaction: undefined, signAndSendTransaction: async () => { asks++; await sign.p; return new Uint8Array(64).fill(7); } }; r.rerender();
    m.runPlan.mockImplementation(async (d: { wallet: { signAndSendTransaction: (t: unknown) => Promise<unknown> } }, _: string, make: () => Promise<{ amount: bigint }>) => { const p = await make(); await d.wallet.signAndSendTransaction({}); chain = { ...chain, equity: chain.equity - p.amount }; return { signature: "out", plan: p }; });
    fills({ size: 50n * U }); let one!: Promise<unknown>; await act(async () => { one = press(r, false, 50n * U, true); await waitFor(() => expect(asks).toBe(1)); await tick(); });
    m.seatOrder.mockResolvedValue({ kind: "refused", why: "price", text: "The price moved." }); await act(async () => { await press(r, false, 50n * U, true); });
    fills({ size: 90n * U }); const said: string[] = []; await act(async () => { await press(r, true, 40n * U, false, undefined, undefined, (o) => said.push(o)); });
    expect(orders()).toEqual(["close", "close"]); expect(said).toEqual(["failed"]); expect(r.result.current.busy).toBeNull(); expect(r.result.current.status).toMatchObject({ tone: "bad", text: MONEY_ASKED, aside: "buy" });
    await act(async () => { sign.open(); await one; }); await act(async () => { await press(r, true, 40n * U, false); }); expect(orders()).toEqual(["close", "close", "buy"]); // once the wallet has answered the next press goes
  }, 20_000);
  it("the answer to the part's pay-out got lost: no order goes before the next pay-out has looked at what left", async () => {
    const land = door(), next = door(), { r, one } = await signedPart([{ land: land.p, fails: new Error("The wallet did not say whether it sent this: it may still land.") }, { plan: next.p }]); fills({ size: 0n }); let two!: Promise<unknown>;
    await act(async () => { two = press(r, false, 50n * U, true); await tick(); land.open(); await one; await waitFor(() => expect(m.planLeave).toHaveBeenCalledTimes(2)); await tick(); }); expect(mayPress(r)).toBe(false);
    await act(async () => { void press(r, true, 40n * U, false, undefined, 100_000n * U); await tick(200); }); expect(orders()).toEqual(["close", "close"]); await act(async () => { next.open(); await two; }); expect(chain.equity).toBe(0n);
  }, 20_000);
  it.each([["all of it", 100n * U, 0n], ["a part", 50n * U, 50n * U]])("an order went before the pay-out of %s and was refused: the page says where the closed money is", async (_, qty, size) => {
    const plan = door(), r = await start({ size: 100n * U, equity: 100_000n * U, seq: 1n }), w = wallets([{ plan: plan.p }]); fills({ size }); let one!: Promise<unknown>; await act(async () => { one = press(r, false, qty, true); await waitFor(() => expect(m.planLeave).toHaveBeenCalledTimes(1)); });
    m.seatOrder.mockResolvedValue({ kind: "refused", why: "price", text: "The price moved past your limit. Nothing happened." }); await act(async () => { await press(r, true, 10n * U, false); plan.open(); await one; });
    expect(w.signed).toBe(0); expect(r.result.current.status).toMatchObject({ tone: "bad", text: `The price moved past your limit. Nothing happened. ${CLOSED_STAYS}` });
  }, 20_000);
  it("the same, pressed in the moment of the fill, on a page that still shows the position: it does not say that the money stands behind one", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }), w = wallets([]); let buy!: Promise<unknown>;
    m.seatOrder.mockImplementation(async (_: unknown, __: unknown, o: { qty: bigint; reduceOnly: boolean }, say: (s: object) => void) => { chain = { ...chain, seq: chain.seq + 1n, size: 0n }; const fill = { sig: "f", px: P, qty: o.qty, slot: 102n }; say({ at: "confirmed", fill }); await tick(); buy = press(r, true, 10n * U, false); await tick(); return { kind: "filled", fill }; });
    await act(async () => { await press(r, false, 100n * U, true); await buy; }); expect(w.signed).toBe(0); expect(orders()).toEqual(["close"]); expect(r.result.current.status!.tone).toBe("bad"); expect(r.result.current.status!.text).toContain(CLOSED_STAYS); expect(r.result.current.status!.text).not.toContain(MONEY_BEHIND);
  }, 20_000);
  it("a node that stays 12 s behind the fill: the money still goes to the wallet", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 }); try {
      const r = await start({ size: 100n * U, equity: 100n * U, seq: 1n }), reads = m.readSeatView.getMockImplementation()!, old = await reads(); let from = 0;
      m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { chain = { ...chain, size: 0n, seq: 2n }; from = Date.now(); const fill = { sig: "f", px: P, qty: w.qty, slot: 101n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
      m.readSeatView.mockImplementation(async (...a: unknown[]) => (from && Date.now() - from < 12_000 ? old : reads(...a))); await reduce(r, 100n * U); expect(asked()).toEqual([{ held: 0n, amount: undefined }]); expect(r.result.current.status!.tone).toBe("good");
    } finally { vi.useRealTimers(); }
  }, 20_000);
});

/** 27 Dec, the reading of this change by somebody else: what went wrong when a read was late, or when two things happened at once */
describe("between two steps something else happens", () => {
  const buy = (r: R, qty: bigint, first?: object, done?: (o: string) => void) => act(async () => { await r.result.current.trade({ buys: true, qty, worst: P, reduceOnly: false } as never, first as never, done as never); });
  it("the deposit landed and no read after it answers: the amount leaves the box and it is said where the money is, so nobody puts it in twice", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 }); try {
      const r = await start({ size: 10n * U, equity: 80n * U, seq: 1n }), said: string[] = []; m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); m.readSeatView.mockRejectedValue(new Error("429")); return { signature: "in", plan: p }; });
      await buy(r, 10n * U, { amount: 50n * U, of: 50n * U, done: (o: string) => said.push(o) });
      expect(said).toEqual(["landed"]); expect(m.seatOrder).not.toHaveBeenCalled(); expect(r.result.current.status!.text).toContain(MONEY_BEHIND); expect(r.result.current.status!.text).not.toMatch(/Nothing was sent|No money moved/); expect(r.result.current.status!.moved).toBeUndefined();
    } finally { vi.useRealTimers(); }
  }, 20_000);
  it("money added behind a position: once the chain has it the answer is good, also when no read follows", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, advanceTimeDelta: 200 }); try {
      const r = await start({ size: 10n * U, equity: 80n * U, seq: 1n }), said: string[] = []; m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); m.readSeatView.mockRejectedValue(new Error("429")); return { signature: "in", plan: p }; });
      await act(async () => { await r.result.current.enter(50n * U, false, (o) => said.push(o)); }); expect(said).toEqual(["landed"]); expect(r.result.current.status).toMatchObject({ tone: "good" });
    } finally { vi.useRealTimers(); }
  }, 20_000);
  it("a deposit without an answer that lands later: its amount leaves the box then, and the page says that no order was sent", async () => {
    const r = await start({ size: 10n * U, equity: 80n * U, seq: 1n }), said: string[] = []; m.runPlan.mockRejectedValue(new Error("The wallet did not say whether it sent this: it may still land."));
    await buy(r, 10n * U, { amount: 50n * U, of: 50n * U, done: (o: string) => said.push(o) }); expect(said).toEqual(["unknown"]);
    chain = { ...chain, equity: 130n * U }; await waitFor(() => expect(said).toEqual(["unknown", "landed"]), { timeout: 8_000 }); expect(r.result.current.status).toMatchObject({ tone: "bad", text: `No order was sent. ${MONEY_BEHIND}` });
  }, 15_000);
  it("the same, with the deposit on the page before the unclear answer: its own signature says that it landed, and no other rise of the money does", async () => {
    const SIG = "5".repeat(88), late = (first: object) => Object.assign(new Error("Transaction confirmation timeout: it may still land."), first); let st: object | null = null;
    const r = await start({ size: 10n * U, equity: 80n * U, seq: 1n }, {}, undefined, async () => ({ value: st })), said: string[] = [], one = r.result.current;
    m.runPlan.mockImplementation(async () => { chain = { ...chain, equity: 130n * U }; await new Promise((x) => setTimeout(x, 6_000)); /* the page reads its account each 5 s */ throw late({ signature: SIG }); });
    let end!: Promise<unknown>; await act(async () => { end = one.enter(50n * U, false, (o) => said.push(o)); await end; }); expect(said).toEqual(["unknown"]); expect(r.result.current.view!.account.capital).toBe(130n * U); await act(async () => { await new Promise((x) => setTimeout(x, 200)); }); expect(said).toEqual(["unknown"]); // not on the chain yet by its signature
    st = { slot: 101, err: null, confirmationStatus: "confirmed" }; await waitFor(() => expect(said).toEqual(["unknown", "landed"]), { timeout: 6_000 }); expect(r.result.current.status).toMatchObject({ tone: "good", text: "Your money is behind your position." });
  }, 25_000);
  it("a deposit that failed on the chain, and other money that comes in: the amount stays in the box", async () => {
    const r = await start({ size: 10n * U, equity: 80n * U, seq: 1n }, {}, undefined, async () => ({ value: { slot: 101, err: { InstructionError: [0, "Custom"] }, confirmationStatus: "confirmed" } })), said: string[] = [];
    m.runPlan.mockRejectedValue(Object.assign(new Error("Transaction confirmation timeout: it may still land."), { signature: "5".repeat(88) })); await act(async () => { await r.result.current.enter(10n * U, false, (o) => said.push(o)); });
    chain = { ...chain, equity: 95n * U }; await act(async () => { await new Promise((x) => setTimeout(x, 6_000)); }); expect(said).toEqual(["unknown"]); expect(r.result.current.status!.tone).toBe("bad");
  }, 15_000);
  it("a new position is opened while the page still reads after a close: the close's pay-out does not touch the money behind it", async () => {
    let slow!: () => void; const wait = new Promise<void>((x) => { slow = x; }); let n = 0;
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }, {}, () => (n++ ? Promise.resolve() : wait)); fills({ size: 0n }); let one!: Promise<unknown>;
    { const now = m.readSeatView.getMockImplementation()!; let k = 0; m.readSeatView.mockImplementation(async (...x: unknown[]) => { if (chain.seq > 1n && ++k === 2) await wait; return now(...x); }); } // the pay-out no longer waits for the page's reads: its own read of the chain (the second after the fill) is held up as well
    await act(async () => { one = r.result.current.trade({ buys: false, qty: 100n * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(m.seatOrder).toHaveBeenCalledTimes(1)); await new Promise((x) => setTimeout(x, 50)); });
    fills({ size: 40n * U }); let two!: Promise<unknown>; await act(async () => { two = r.result.current.trade({ buys: true, qty: 40n * U, worst: P, reduceOnly: false } as never); await new Promise((x) => setTimeout(x, 50)); slow(); await two; }); expect(m.seatOrder).toHaveBeenCalledTimes(2); await act(async () => { slow(); await one; await new Promise((x) => setTimeout(x, 700)); });
    expect(m.planLeave).not.toHaveBeenCalled(); expect(m.runPlan).not.toHaveBeenCalled();
  });
  it.each([["all of it", 0n], ["a part", 60n]])("the pay-out of %s is planned and the wallet not asked yet: a new order goes first and the wallet never opens for the pay-out; once it is asked the order waits, as before", async (_, stays) => {
    let plan!: () => void; const held = new Promise<void>((x) => { plan = x; }); const wallet = { asked: 0, sign: null as null | (() => void) }, r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n });
    m.wallet = { ...(m.wallet as object), signTransaction: () => { wallet.asked++; return new Promise((ok) => { wallet.sign = () => ok({}); }); } }; r.rerender();
    m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, __: string, make: () => Promise<unknown>) => { const p = await make(); await held; await d.wallet.signTransaction({}); return { signature: "out", plan: p }; });
    fills({ size: stays * U }); let one!: Promise<unknown>; await act(async () => { one = r.result.current.trade({ buys: false, qty: (100n - stays) * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(m.planLeave).toHaveBeenCalledTimes(1)); });
    expect(r.result.current).toMatchObject({ busy: "withdraw", yields: true }); fills({ size: (stays + 40n) * U }); await buy(r, 40n * U); expect(m.seatOrder).toHaveBeenCalledTimes(2); const said = r.result.current.status!.text;
    await act(async () => { plan(); await one; }); expect(wallet.asked).toBe(0); expect(r.result.current.status!.text).toBe(said); expect(r.result.current).toMatchObject({ busy: null, yields: false, outWaits: false });
    // the next close: its wallet is asked, and from then on nothing that opens goes past it
    fills({ size: 0n }); let three!: Promise<unknown>; await act(async () => { three = r.result.current.trade({ buys: false, qty: (stays + 40n) * U, worst: P, reduceOnly: true } as never); await waitFor(() => expect(wallet.asked).toBe(1)); });
    expect(r.result.current).toMatchObject({ busy: "withdraw", yields: false }); await buy(r, 5n * U); expect(m.seatOrder).toHaveBeenCalledTimes(3); await act(async () => { wallet.sign!(); await three; }); expect(wallet.asked).toBe(1);
  });
  it("another device's order went through right after the close: nothing is paid out from behind it, and it is said", async () => {
    const r = await start({ size: 100n * U, equity: 50_000n * U, seq: 1n }); fills({ size: 40n * U, seq: 3n }); await reduce(r, 100n * U);
    expect(m.planLeave).not.toHaveBeenCalled(); expect(r.result.current.status!.text).toBe("Closed. Another order went through after it, so the money stays behind your position.");
  });
  it.each([["settleClose", {}], ["clear", {}], ["end", {}]] as const)("%s: the wallet closes, which leaves the seat's number as it was, and the money goes to the wallet all the same", async (name) => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); m.runPlan.mockImplementation(async (_: unknown, label: string, plan: () => Promise<unknown>) => { if (label.startsWith("Waiting")) { chain = { ...chain, size: 0n, equity: 78n * U }; return { signature: "close", plan: {} }; } return { signature: "out", plan: await plan() }; });
    await act(async () => { await r.result.current[name](); }); expect(asked()).toEqual([{ held: 0n, amount: undefined }]); expect(r.result.current.status).toMatchObject({ tone: "good", text: "$78.00 went to your wallet." });
  });
  it("the account is gone with the close: nothing is asked for", async () => {
    const r = await start({ size: 100n * U, equity: 80n * U, seq: 1n }); m.runPlan.mockImplementation(async () => { m.readSeatView.mockResolvedValue(null); return { signature: "close", plan: {} }; });
    await act(async () => { await r.result.current.end(); }); expect(m.planLeave).not.toHaveBeenCalled(); expect(r.result.current.status).toMatchObject({ tone: "good" }); expect(r.result.current.view).toBeNull();
  });
  it("\"Send to wallet\" says what the page showed: money that waits, and no position", async () => {
    const r = await start({ size: 0n, equity: 500n * U, seq: 1n }); await act(async () => { await r.result.current.leave(); }); expect(asked()).toEqual([{ held: 0n, amount: undefined }]);
  });
  it("money that waited here leaves while the wallet's window is open: the order for all of it does not go out", async () => {
    const r = await start({ size: 0n, equity: 50n * U, seq: 1n }); m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); chain = { ...chain, equity: 50n * U }; return { signature: "in", plan: p }; });
    await buy(r, 10n * U, { amount: 50n * U, of: 100n * U }); expect(m.seatOrder).not.toHaveBeenCalled(); expect(r.result.current.status!.text).toBe(`Less of your money here counts for an order than when you pressed, so no order was sent. ${MONEY_WAITS}`);
    m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); chain = { ...chain, equity: 100n * U }; return { signature: "in", plan: p }; }); fills({ size: 10n * U }); await buy(r, 10n * U, { amount: 50n * U, of: 100n * U }); expect(m.seatOrder).toHaveBeenCalledTimes(1);
  });
  it("the same when the wallet only lets this browser trade and brings no money; with nothing left at all the page does not say that any waits", async () => {
    for (const left of [50n * U, 0n]) {
      const r = await start({ size: 0n, equity: 100n * U, seq: 1n }); m.seatOrder.mockClear(); m.readSeatView.mockImplementation(((f) => async (...a: unknown[]) => { const v = await f(...a) as { seat: { keys: unknown[] } }; return { ...v, seat: { ...v.seat, keys: chain.equity === 100n * U ? [] : v.seat.keys } }; })(m.readSeatView.getMockImplementation()!));
      m.runPlan.mockImplementation(async () => { chain = { ...chain, equity: left }; return { signature: "in", plan: {} }; }); if (left === 0n) chain = { ...chain }; await buy(r, 10n * U, { amount: 0n, of: 100n * U });
      expect(m.seatOrder).not.toHaveBeenCalled(); expect(r.result.current.status!.text).toBe(`Less of your money here counts for an order than when you pressed, so no order was sent.${left ? ` ${MONEY_WAITS}` : ""}`); cleanup();
    }
  });
  it("another device opens a position while the wallet's window is open: that is said, and that the money stands behind it", async () => {
    const r = await start({ size: 0n, equity: 50n * U, seq: 1n }); m.runPlan.mockImplementation(async () => { chain = { ...chain, size: 5n * U, equity: 100n * U, seq: 2n }; return { signature: "in", plan: {} }; });
    await buy(r, 10n * U, { amount: 50n * U, of: 100n * U }); expect(m.seatOrder).not.toHaveBeenCalled(); const t = r.result.current.status!.text; expect(t).toMatch(/position/); expect(t).toContain(MONEY_BEHIND); expect(t).not.toMatch(/has left|waits for you/);
  });
});

describe("how much of a part goes out", () => {
  const after = (equity: bigint, size: bigint) => ({ account: { equity, capital: equity, lockedMargin: 0n, positions: [{ side: "long", size, notional: (size * P) / U, pnl: 0n }] } }) as never;
  it("its share, or what the program lets go when that is less; whole cents, never more", () => {
    let byShare = 0, byProgram = 0; const was = 10n * U; for (const left of [1n, 3n, 5n, 7n, 9n]) for (let i = 1n; i <= 40n; i++) {
      const size = left * U, v = after((size * P * i) / (U * 20n) + 12_345n, size), free = freeOf((v as { account: never }).account, fixtureLimits as never, undefined as never)!, out = payOut(was, v, fixtureLimits as never)!, share = ((v as { account: { equity: bigint } }).account.equity * (was - size)) / was;
      expect(out).toBeLessThanOrEqual(free > 0n ? free : 0n); expect(out).toBeLessThanOrEqual(share); expect(out % 10_000n).toBe(0n); const most = free < share ? free : share; expect((most > 0n ? most : 0n) - out).toBeLessThan(10_000n); if (out > 0n) { if (free < share) byProgram++; else byShare++; }
    }
    expect(byShare).toBeGreaterThan(20); expect(byProgram).toBeGreaterThan(10);
  });
  it("nothing closed, or more open than before: nothing", () => { expect([payOut(U, after(100n * U, U), fixtureLimits as never), payOut(U, after(100n * U, 2n * U), fixtureLimits as never)]).toEqual([0n, 0n]); });
});
