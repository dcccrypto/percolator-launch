// @vitest-environment happy-dom
/**
 * A Buy whose deposit was made ready while the amount stood in the box: the wallet opens at the press, and what the chain is asked at the press is answered before anything that was signed is sent.
 * The real desk (useSeat), with stand-ins for the chain, the servers, the wallet and the sender; the real sender (lib/tx.ts) has its own rows at the end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, SystemProgram, type TransactionInstruction } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn(), seatOrder: vi.fn(), planEnter: vi.fn(), testAhead: vi.fn(), sendPlan: vi.fn(), poolEnded: vi.fn(), stored: null as unknown }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }), getNetwork: () => "devnet" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), testAhead: (...a: unknown[]) => m.testAhead(...a) }));
vi.mock("@/lib/engine/send", async (o) => ({ ...(await o<object>()), sendPlan: (...a: unknown[]) => m.sendPlan(...a) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/views/pool-end", async (o) => ({ ...(await o<object>()), poolEnded: (...a: unknown[]) => m.poolEnded(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: (...a: unknown[]) => m.seatOrder(...a) }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planEnter: (...a: unknown[]) => m.planEnter(...a) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({ ...(await o<object>()), browserKeys: () => ({ get: async () => m.stored, put: async (_: string, key: unknown) => { m.stored = key; }, make: async () => KEY, drop: async () => {} }) }));
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { POOL_CLOSED } from "@/lib/engine/addons/views/pool-end";
import { pollConfirmation, sendTx } from "@/lib/tx";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, KEY = { publicKey: k(), sign: async () => new Uint8Array(64) }, P = F.market.markPrice, AMOUNT = 10n * U;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
type Chain = { size: bigint; equity: bigint; seq: bigint; portfolio: ReturnType<typeof k> } | null;
let chain: Chain, hold: Promise<void> | null, sent: string[], asked: number;
const start = async (first: Chain, o: { ends?: bigint; think?: number } = {}) => {
  chain = first; hold = null; sent = []; asked = 0; m.stored = first ? KEY : null;
  const program = k(), me = k(), cfg = k(), pool = { program, cfg, percolator: k(), dex: k(), market: k(), lpPortfolio: k(), rcPda: k() };
  const view = () => chain && ({ address: deriveSeat(program, cfg, me)[0], seat: { wallet: me, owner: me, asked: false, forced: false, askSlot: 0n, ownSlot: 20n, askTime: 0n, askQty: 0n, seq: chain.seq, keys: [{ key: KEY.publicKey, until: 1n << 60n, end: 1n << 60n, place: 0 }], portfolio: chain.portfolio },
    account: { equity: chain.equity, capital: chain.equity, lockedMargin: 0n, positions: chain.size ? [{ side: "long", size: chain.size, notional: (chain.size * P) / U, pnl: 0n }] : [] }, slot: 100n, at: Date.now() });
  m.readPool.mockImplementation(async () => ({ pool, cfg: {} })); m.readSeatView.mockImplementation(async () => { await hold; return view(); }); m.poolEnded.mockImplementation(async () => { await hold; return false; });
  m.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [P, P], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  m.wallet = { publicKey: me, signTransaction: async (t: unknown) => { asked++; if (o.think) await new Promise((r) => setTimeout(r, o.think)); return t; } };
  const fresh = Keypair.generate();
  m.planEnter.mockImplementation(async () => ({ label: "deposit", instructions: [], signers: chain ? [] : [fresh], portfolio: chain?.portfolio ?? fresh.publicKey })); m.testAhead.mockImplementation(async (_: unknown, __: unknown, of: unknown) => ({ of, at: Date.now(), gate: {}, balance: 1e9 }));
  // like lib/tx.ts: the plan, the wallet, then it goes out
  m.runPlan.mockImplementation(async (d: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }, _: string, plan: () => Promise<{ portfolio: ReturnType<typeof k> }>) => { const p = await plan(); await d.wallet.signTransaction({}); sent.push("deposit"); chain = { size: chain?.size ?? 0n, equity: (chain?.equity ?? 0n) + AMOUNT, seq: chain?.seq ?? 65_536n, portfolio: p.portfolio }; return { signature: "in", plan: p }; });
  m.seatOrder.mockImplementation(async (_: unknown, __: unknown, w: { qty: bigint }, say: (s: object) => void) => { sent.push("order"); const fill = { sig: "fill", px: P, qty: w.qty, slot: 101n, exit: false }; say({ at: "filled", fill }); say({ at: "confirmed", fill }); return { kind: "filled", fill }; });
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, dep: { risk: { program }, orderServers: ["ws://ahead"] } } as never, it_ = { riskCfg: cfg, bySeat: true, seat: view(), official: true, asset: "NEET", markPrice: P, limitsInput: F, ...(o.ends !== undefined ? { lock: { end: o.ends } } : {}) } as never;
  const r = renderHook(() => useSeat(ctx, it_, async () => {}), { wrapper: wrap }); await waitFor(() => expect(r.result.current.view !== undefined).toBe(true)); await waitFor(() => expect(r.result.current.knows).toBe(true));
  // the amount stands in the box
  const ready = async (amount = AMOUNT) => { act(() => { r.result.current.ready?.(amount); }); await act(async () => { await new Promise((x) => setTimeout(x, 330)); }); };
  let over!: Promise<boolean>; const press = async (amount = AMOUNT) => { act(() => { over = r.result.current.trade({ buys: true, qty: U, worst: P, reduceOnly: false } as never, { amount }); }); await act(async () => { await new Promise((x) => setTimeout(x, 40)); }); };
  return { r, ready, press, end: async () => { await act(async () => { await over; }); return r.result.current.status!; } };
};
const blocked = () => { let go!: () => void; hold = new Promise((ok) => { go = ok; }); return () => { hold = null; go(); }; };
const held = (size = 5n * U): NonNullable<Chain> => ({ size, equity: 100n * U, seq: 70_000n, portfolio: k() });
beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); }); afterEach(() => cleanup());

describe("a Buy whose deposit was made ready before the press", () => {
  for (const [name, c] of [["adding to a position", held()], ["a wallet without an account here", null]] as const) it(`${name}: the wallet opens before the chain has answered anything, and nothing leaves until it has`, async () => {
    const t = await start(c); await t.ready(); const go = blocked(); await t.press(); expect(asked).toBe(1); await act(async () => { await new Promise((x) => setTimeout(x, 60)); }); expect(sent).toEqual([]);
    go(); expect((await t.end()).tone).toBe("good"); expect(sent).toEqual(["deposit", "order"]); expect(m.planEnter).toHaveBeenCalledTimes(1);
  });
  it("another amount than the one made ready: the chain is asked before the wallet, as without it", async () => {
    const t = await start(held()); await t.ready(20n * U); const go = blocked(); await t.press(); expect(asked).toBe(0); go(); expect((await t.end()).tone).toBe("good"); expect(asked).toBe(1);
  });
  it("the position is another one by now: what was signed is not sent", async () => {
    const t = await start(held()); await t.ready(); chain = { ...chain!, size: 9n * U }; await t.press(); const s = await t.end(); expect(s).toMatchObject({ tone: "bad", text: expect.stringMatching(/Your position changed after you pressed.*Nothing more was sent/) }); expect([asked, sent]).toEqual([1, []]);
  });
  it("an account was opened elsewhere meanwhile: the same", async () => {
    const t = await start(null); await t.ready(); chain = held(0n); await t.press(); const s = await t.end(); expect(s.text).toMatch(/account in this market changed after you pressed. Nothing more was sent/); expect([asked, sent]).toEqual([1, []]);
  });
  it("the market's date has come: the same, in its own words", async () => {
    const t = await start(held(), { ends: 1n }); await t.ready(); m.poolEnded.mockResolvedValue(true); await t.press(); expect((await t.end()).text).toBe(POOL_CLOSED); expect([asked, sent]).toEqual([1, []]);
  });
  it("whether that date has come cannot be read: nothing is sent", async () => {
    const t = await start(held(), { ends: 1n }); await t.ready(); m.poolEnded.mockRejectedValue(new Error("x")); await t.press(); expect((await t.end()).text).toMatch(/could not be read, so nothing was sent/); expect(sent).toEqual([]);
  });
  it("the page knows a newer account than the one it was made on: the chain is asked before the wallet", async () => {
    const t = await start(held()); await t.ready(); chain = { ...chain!, equity: 50n * U, seq: chain!.seq + 1n }; await act(async () => { await t.r.result.current.enter(0n, true); }); const before = asked, go = blocked(); await t.press(); expect(asked).toBe(before); go(); await t.end();
  });
  it("the key it was made with is kept before the wallet opens, and not before the press", async () => {
    const t = await start(null); await t.ready(); expect(m.stored).toBeNull(); const go = blocked(); await t.press(); expect([asked, m.stored]).toEqual([1, KEY]); go(); await t.end();
  });
});

describe("the account after the deposit", () => {
  // the sender looks for the deposit three times; a read that is asked for after it is confirmed never comes back
  const run = async (slots: number[]) => {
    const t = await start(held()); let reads = 0; const froms: bigint[] = [], plain = m.readSeatView.getMockImplementation()!;
    m.sendPlan.mockImplementation(async (a: { quick?: () => void }) => { for (const _ of slots) a.quick?.(); return "in"; });
    const send = m.runPlan.getMockImplementation()!;
    m.runPlan.mockImplementation(async (d: { sender?: (a: object) => Promise<string> }, ...rest: unknown[]) => { const r = await send(d, ...rest); m.readSeatView.mockImplementation(async (_c: unknown, _p: unknown, _w: unknown, from?: bigint) => { if (from === undefined || from > 100n) { reads++; return new Promise(() => {}); } froms.push(from); const v = (await plain()) as object; return { ...v, slot: BigInt(slots[froms.length - 1]!) }; }); await d.sender?.({ plan: r.plan }); return r; });
    await t.press(); await act(async () => { await new Promise((x) => setTimeout(x, 60)); }); return { froms, reads: () => reads };
  };
  it("a read from the deposit's slot that was asked for beside its status is enough for the order; no two ask the same", async () => {
    const { froms } = await run([99, 100, 101]); expect(sent).toEqual(["deposit", "order"]); expect(new Set(froms).size).toBe(3);
  });
  it("where all of them are from before that slot, the order waits for one that is not", async () => { const r = await run([99, 100, 100]); expect(sent).toEqual(["deposit"]); expect(r.reads()).toBeGreaterThan(0); });
});

describe("the time that the page says", () => {
  it("counts from the press and leaves out the time the wallet stood open", async () => {
    const t = await start(held(), { think: 600 }); const go = blocked(); await t.press(); await act(async () => { await new Promise((x) => setTimeout(x, 260)); }); go(); const s = await t.end(); // 300 ms of reading, then somebody reads the wallet's window
    expect(s.ms).toBeGreaterThanOrEqual(290); expect(s.ms).toBeLessThan(600);
  });
});

describe("a send with a test run from before the press", () => {
  const run = (over: { at?: number; other?: boolean; balance?: number } = {}) => {
    const kp = Keypair.generate(), instructions: TransactionInstruction[] = [SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: k(), lamports: 1 })];
    const conn = { rpcEndpoint: "https://api.devnet.solana.com", getRecentPrioritizationFees: vi.fn().mockResolvedValue([]), getBalance: vi.fn().mockResolvedValue(over.balance ?? 5e9), getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1e7 }), getBlockHeight: vi.fn().mockResolvedValue(1), simulateTransaction: vi.fn().mockResolvedValue({ value: { err: null, logs: [], unitsConsumed: 1_000 } }) };
    const signTransaction = vi.fn(async (): Promise<never> => { throw new Error("User rejected the request."); }), gate = { consumed: 1_000, err: null, logs: [], rpcFailed: false, slot: 5, simulated: [] };
    return { conn, signTransaction, done: sendTx({ connection: conn as never, wallet: { publicKey: kp.publicKey, signTransaction }, instructions, computeUnitsFromSim: { cap: 400_000 }, maxRetries: 0, tested: { of: over.other ? [...instructions] : instructions, at: over.at ?? Date.now(), gate, balance: over.balance ?? 5e9 } }).catch((e: Error) => e.message) };
  };
  it("young and of the very same list: the node is not asked to run it again", async () => { const s = run(); await s.done; expect(s.conn.simulateTransaction).not.toHaveBeenCalled(); expect(s.signTransaction).toHaveBeenCalledTimes(1); });
  it("ten seconds old, or of another list: it is run before the wallet opens, as always", async () => { for (const o of [{ at: Date.now() - 10_000 }, { other: true }]) { const s = run(o); await s.done; expect(s.conn.simulateTransaction).toHaveBeenCalledTimes(1); } });
  it("too little SOL then: it is asked once more, and said before the wallet opens", async () => { const s = run({ balance: 0 }); expect(await s.done).toMatch(/Insufficient SOL/); expect(s.conn.getBalance).toHaveBeenCalledTimes(1); expect(s.signTransaction).not.toHaveBeenCalled(); });
});

describe("looking for a deposit that was sent", () => {
  const chainOf = (answer: (ms: number) => Promise<unknown>) => { const t0 = Date.now(), looks: number[] = []; return { looks, conn: { rpcEndpoint: "https://api.devnet.solana.com", getSignatureStatuses: vi.fn(async () => { looks.push(Date.now() - t0); return { value: [await answer(Date.now() - t0)] }; }), getBlockHeight: vi.fn().mockResolvedValue(1) } as never }; };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms)), at = (status: string, err: unknown = null) => ({ confirmationStatus: status, err, slot: 7 });
  it("a node that takes 300 ms for an answer is asked again before it has answered, and never more than six times at once; nothing is asked after the end", async () => {
    const beside = vi.fn(), c = chainOf(async (ms) => { await wait(300); return ms < 320 ? null : at("finalized"); }), t0 = Date.now(); await pollConfirmation(c.conn, "a", undefined, undefined, beside);
    expect(Date.now() - t0).toBeLessThan(900); expect(c.looks.filter((x) => x < 290).length).toBeGreaterThanOrEqual(2); expect(beside).toHaveBeenCalledTimes(c.looks.length); const n = c.looks.length; await wait(400); expect(c.looks.length).toBe(n);
  });
  it("only processed is not in yet", async () => { const c = chainOf(async (ms) => at(ms < 400 ? "processed" : "confirmed")), t0 = Date.now(); await pollConfirmation(c.conn, "b", undefined, undefined, () => {}); expect(Date.now() - t0).toBeGreaterThanOrEqual(400); });
  it("one that failed on the chain is said to have failed", async () => { await expect(pollConfirmation(chainOf(async () => at("confirmed", { InstructionError: [0, { Custom: 9 }] })).conn, "c", undefined, undefined, () => {})).rejects.toThrow(/Transaction failed/); });
  it("a node that says nothing: six questions, then the way it goes everywhere else", async () => {
    let silent = true; const c = chainOf(async () => (silent ? new Promise(() => {}) : at("confirmed"))), p = pollConfirmation(c.conn, "d", undefined, undefined, () => {}); await wait(2_300); expect(c.looks.length).toBe(6); silent = false; await p; expect(c.looks.length).toBeGreaterThan(6);
  }, 10_000);
  it("a node that refuses the question is asked on", async () => { const c = chainOf(async (ms) => { if (ms < 400) throw new Error("429"); return at("confirmed"); }), t0 = Date.now(); await pollConfirmation(c.conn, "f", undefined, undefined, () => {}); expect(Date.now() - t0).toBeLessThan(900); });
  it("without somebody waiting it is asked as before", async () => { const c = chainOf(async (ms) => (ms < 200 ? null : at("confirmed"))); await pollConfirmation(c.conn, "e"); expect(c.looks.length).toBeLessThanOrEqual(3); });
});

describe("the test run ahead of the press", () => {
  const run = async (over: { err?: unknown; down?: string } = {}) => {
    const real = await vi.importActual<typeof import("@/lib/tx")>("@/lib/tx"), me = k(), list = [SystemProgram.transfer({ fromPubkey: me, toPubkey: k(), lamports: 1 })];
    const say = (name: string, v: unknown) => vi.fn(async () => { if (over.down === name) throw new Error("fetch failed"); return v; });
    const conn = { rpcEndpoint: `https://rpc-${me.toBase58()}.invalid`, getRecentPrioritizationFees: say("fee", []), getBalance: say("balance", 5e9), getLatestBlockhash: say("hash", { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1e7 }), simulateTransaction: say("run", { value: { err: over.err ?? null, logs: [], unitsConsumed: 1_000 } }) };
    return { list, is: await real.testAhead(conn as never, me, list) };
  };
  it("green: it stands for that list", async () => { const { list, is } = await run(); expect(is?.of).toBe(list); expect(is?.balance).toBe(5e9); });
  it("refused, or the node does not answer: none, so the press asks for itself", async () => { expect((await run({ err: { InstructionError: [0, { Custom: 9 }] } })).is).toBeNull(); for (const down of ["run", "balance"]) expect((await run({ down })).is, down).toBeNull(); });
});
