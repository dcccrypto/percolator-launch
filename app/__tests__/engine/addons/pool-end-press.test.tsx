// @vitest-environment happy-dom
/** An order with a deposit on a pool that has a date: the chain is asked at the press, before any money moves. The desk is the real one; the chain, the servers and the wallet's planner are stand-ins. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), seatOrder: vi.fn(), planEnter: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => m.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planEnter: (...a: unknown[]) => m.planEnter(...a) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => KEY, put: async () => {}, make: async () => KEY, drop: async () => {} }) }));
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = fixtureLimits.market.markPrice;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const NEVER = 0xffffffffffffffffn, END = 1_800_000_000n;
const bytes = (end: bigint) => { const b = Buffer.alloc(472); b[6] = 0x81; b.writeBigUInt64LE(end, 200); b.writeBigUInt64LE(0x31765f4b434f4c50n, 216); b.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224); return b; };
const clock = (secs: bigint) => { const b = Buffer.alloc(40); b.writeBigInt64LE(secs, 32); return b; };

/** what the node answers about the pool's date; `silent`: nothing comes back; `late`: the answer comes after so many ms */
const node = { end: END, now: END as bigint | null, space: 193_461, silent: false, late: 0, asked: 0 };
/** `lock`: what the page's list read a while ago said */
const press = async (lock: { end: bigint | null; now?: bigint | null } | undefined, /** what happens while the answer about the date is awaited */ meanwhile?: (desk: () => ReturnType<typeof useSeat>) => Promise<void>) => {
  const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() }, portfolio = k();
  let chain = { size: 0n, seq: 1n, equity: 80n * U };
  const view = () => ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n }], portfolio },
    account: { equity: chain.equity, capital: chain.equity, lockedMargin: 0n, positions: chain.size ? [{ side: "long", size: chain.size, notional: (chain.size * P) / U, pnl: 0n }] : [] }, slot: 100n, at: Date.now() });
  m.readPool.mockImplementation(async () => ({ pool, cfg: {} })); m.readSeatView.mockImplementation(async () => view());
  m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { chain = { ...chain, size: w.qty, seq: chain.seq + 1n }; const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n }; say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  m.wallet = { publicKey: me, signTransaction: async (t: unknown) => t };
  m.runPlan.mockImplementation(async (_: unknown, __: string, plan: () => Promise<unknown>) => { const p = await plan(); chain = { ...chain, equity: chain.equity + 50n * U }; return { signature: "in", plan: p }; });
  const conn = {
    getSignatureStatus: async () => ({ value: { slot: 101 } }),
    getMultipleAccountsInfo: async (keys: PublicKey[]) => { node.asked++; if (node.silent) return new Promise<never>(() => {}); if (node.late) await new Promise((ok) => setTimeout(ok, node.late)); return keys.map((key) => key.equals(SYSVAR_CLOCK_PUBKEY) ? (node.now === null ? null : { data: clock(node.now) }) : { data: bytes(node.end) }); },
    _rpcRequest: async () => ({ result: { value: { owner: "BPFLoaderUpgradeab1e11111111111111111111111", space: node.space } } }),
  };
  const ctx = { conn, dep: { risk: { program }, orderServers: ["ws://pool-end"] } } as never, item = { riskCfg: cfg, bySeat: true, seat: view(), official: true, asset: "NEET", markPrice: P, limitsInput: fixtureLimits, ...(lock ? { lock } : {}) } as never;
  const r = renderHook(() => useSeat(ctx, item, async () => {}), { wrapper: wrap }); await waitFor(() => expect(r.result.current.view).toBeTruthy()); await waitFor(() => expect(r.result.current.knows).toBe(true));
  const slow = node.silent || node.late > 0; if (slow) vi.useFakeTimers(); // from the press on: the page is up by now
  let sent!: Promise<boolean>; // two steps: what the desk says in between is shown only once a step is over
  await act(async () => { sent = r.result.current.trade({ buys: true, qty: 10n * U, worst: P, reduceOnly: false } as never, { amount: 50n * U }); });
  await meanwhile?.(() => r.result.current);
  await act(async () => { if (slow) await vi.advanceTimersByTimeAsync(31_000); await sent; });
  vi.useRealTimers();
  return r.result.current.status!;
};
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); Object.assign(node, { end: END, now: END, space: 193_461, silent: false, late: 0, asked: 0 }); m.planEnter.mockResolvedValue({}); });
afterEach(() => { vi.useRealTimers(); cleanup(); });
const nothingMoved = () => { expect(m.planEnter).not.toHaveBeenCalled(); expect(m.runPlan).not.toHaveBeenCalled(); expect(m.seatOrder).not.toHaveBeenCalled(); };

describe("a deposit with an order, on a pool with a date", () => {
  it.each([["the list read it before the date", END - 10n], ["the list could not read the time", null]])("nothing goes in once the date has come (%s)", async (_, now) => {
    const s = await press({ end: END, now }); nothingMoved(); expect(s).toMatchObject({ tone: "bad", text: "This market has closed, so nothing was sent." });
  });
  it("an answer without the time of the chain: nothing is sent, and that is said", async () => {
    node.now = null; const s = await press({ end: END, now: END - 10n }); nothingMoved(); expect(s.text).toMatch(/could not be read, so nothing was sent/);
  });
  it("the list says already that the date has come: nothing goes in, and the chain is not asked again", async () => {
    const s = await press({ end: END, now: END }); nothingMoved(); expect(s.tone).toBe("bad"); expect(s.text).toMatch(/^This market closed on /); expect(node.asked).toBe(0);
  });
  it("before the date it goes", async () => { node.now = END - 1n; await press({ end: END, now: END - 10n }); expect(m.planEnter).toHaveBeenCalledTimes(1); expect(m.seatOrder).toHaveBeenCalledTimes(1); });
  it("beside a build from before the lock it goes", async () => { node.space = 188_197; await press({ end: END, now: null }); expect(m.planEnter).toHaveBeenCalledTimes(1); });
  it.each([["no notice", { end: null }], ["no lock", undefined]])("with %s the date is not asked for, and it goes", async (_, lock) => {
    node.end = NEVER; await press(lock); expect(node.asked).toBe(0); expect(m.planEnter).toHaveBeenCalledTimes(1);
  });
  it("an answer that takes as long as the app's own tries is waited for", async () => {
    node.now = END - 1n; node.late = 25_000; await press({ end: END, now: END - 10n }); expect(m.planEnter).toHaveBeenCalledTimes(1);
  });
  it("a node that says nothing: after half a minute nothing is sent, and that is said", async () => {
    node.silent = true;
    expect(await press({ end: END, now: END - 10n })).toMatchObject({ tone: "bad", text: "Whether this market has closed could not be read, so nothing was sent. Press again in a moment." }); nothingMoved();
  });
  it("a close pressed while the date is awaited is not sent, and that is said", async () => {
    node.now = END - 1n; node.late = 10_000; let said: unknown, waiting: unknown;
    await press({ end: END, now: END - 10n }, async (desk) => {
      await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); waiting = desk().dating;
      await act(async () => { expect(await desk().close(P)).toBe(false); }); said = desk().status?.text;
    });
    expect(waiting).toBe(true); expect(said).toBe("What you pressed before is still going out, so this close was not sent. Press again in a moment.");
    expect(m.seatOrder).toHaveBeenCalledTimes(1); // the order alone
  });
});
