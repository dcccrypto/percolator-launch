// @vitest-environment happy-dom
/** ux-eyes2-1226, 26 Dec, M1 and M2: a page that says something wrong about money, or nothing, right after the user's own transaction. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import bs58 from "bs58";

const mockState = vi.hoisted(() => ({
  wallet: null as null | { publicKey: PublicKey | null; signTransaction: (tx: any) => Promise<any> },
  lane: null as any,
  runPlan: vi.fn(),
  readSeatView: vi.fn(),
  readPool: vi.fn(),
  /** what the chain knows of the signature that the wallet gave */
  tx: null as null | { confirmationStatus: string; err: unknown },
  /** each question about a signature asks this first (it can wait, fail, or answer for itself) */
  asked: null as null | (() => Promise<null | { confirmationStatus: string; err: unknown } | undefined>),
  /** the seat's transactions, newest first; null: the deposit's alone */
  history: null as null | (() => Promise<{ signature: string; slot: number; err: unknown }[]>),
  /** the oldest node that the last question about the history would take an answer from */
  from: undefined as number | undefined, of: "", /** what the program did with the seat in a later transaction */ op: 13,
}));

const mockBuffers = vi.hoisted(() => vi.fn(async () => []));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({ ...(await o<object>()), readBuffers: mockBuffers }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mockState.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => mockState.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => mockState.readPool(...a), readSeatView: (...a: unknown[]) => mockState.readSeatView(...a) }));
// a deposit that also writes this browser's key on a seat that is there (program op 12 takes one order number): what planEnter then says of itself
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planEnter: async () => ({ label: "deposit", instructions: [], signers: [], takesNumber: true }) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => mockState.lane }));

import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

/** the signature that `signs` gives back, as the seat's history lists it where the deposit's transaction names the seat (it opens the account or writes a key; a plain deposit does not); and what can come after it */
const DEPOSIT = { signature: bs58.encode(Buffer.alloc(64, 7)), slot: 101, err: null as unknown }, AFTER = { signature: "another", slot: 150, err: null as unknown };
const sleep = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function setup() {
  const riskProg = k(), coreProg = k(), dex = k(), walletA = k(), cfgA = k(), cfgB = k(), mktA = k(), mktB = k();
  const poolA = { program: riskProg, cfg: cfgA, percolator: coreProg, dex, market: mktA, lpPortfolio: k(), rcPda: k() };
  const poolB = { program: riskProg, cfg: cfgB, percolator: coreProg, dex, market: mktB, lpPortfolio: k(), rcPda: k() };
  mockState.readPool.mockImplementation(async (_c: any, cfg: PublicKey) => ({ pool: cfg.equals(cfgA) ? poolA : poolB, cfg: {} }));
  const mkView = (pool: typeof poolA, owner: PublicKey) => ({
    address: deriveSeat(riskProg, pool.cfg, owner)[0],
    seat: { wallet: owner, owner, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys: [], portfolio: k() },
    account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] },
    slot: 100n, at: Date.now(),
  });
  mockState.readSeatView.mockImplementation(async (_c: any, pool: typeof poolA, owner: PublicKey) => mkView(pool, owner));
  mockState.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  mockState.wallet = { publicKey: walletA, signTransaction: async (t) => t };
  mockState.tx = { slot: 101, confirmationStatus: "confirmed", err: null }; mockState.asked = null; mockState.history = null; mockState.from = undefined; mockState.op = 13;
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }), getSignatureStatuses: async (s: string[], how?: { searchTransactionHistory?: boolean }) => { const own = await mockState.asked?.(); return { value: s.map(() => (how?.searchTransactionHistory ? (own === undefined ? mockState.tx : own) : null)) }; }, getTransaction: async () => ({ meta: null, transaction: { message: { header: { numRequiredSignatures: 0 }, staticAccountKeys: [riskProg, new PublicKey(mockState.of)], compiledInstructions: [{ programIdIndex: 0, accountKeyIndexes: [1], data: new Uint8Array([mockState.op]) }] } } }), getSignaturesForAddress: async (a: PublicKey, how?: { minContextSlot?: number }) => { if (how?.minContextSlot !== undefined) { mockState.from = how.minContextSlot; mockState.of = String(a); } return mockState.history ? mockState.history() : []; } }, dep: { risk: { program: riskProg }, orderServers: ["ws://f02"] } } as any;
  const itemA = { riskCfg: cfgA, bySeat: true, seat: mkView(poolA, walletA), official: true, asset: "AAA" } as any;
  const itemB = { riskCfg: cfgB, bySeat: true, seat: mkView(poolB, walletA), asset: "BBB" } as any;
  return { riskProg, walletA, cfgB, ctx, itemA, itemB };
}

import * as poll from "@/lib/engine/poll";
import * as lost from "@/components/lean/app/terminal/lost-order";
import { LeanAppProvider } from "@/components/lean/app/LeanAppProvider";
import useSWR from "swr";

vi.mock("@/hooks/lean/useLeanEngine", () => ({ useLeanAdapter: () => ({ adapter: null, info: null, error: null, connection: {} }), useLeanData: () => ({ refresh: async () => {} }) }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/hooks/lean/addons/useMarketLimits", () => ({ useMarketLimits: () => ({ busy: null, items: [], refresh: async () => {} }) }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({}) }));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => { const m = new Map<string, unknown>(); return { ...(await o<object>()), browserKeys: () => ({ get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: unknown) => { m.set(k, v); }, make: async () => ({ publicKey: k(), sign: async () => new Uint8Array(64) }), drop: async (k: string) => { m.delete(k); } }) }; });
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async () => "sig" }));

/** the wallet of the press signs the deposit (what a page that is loaded again can ask the chain for) */
const signs = (deps: unknown) => (deps as { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }).wallet.signTransaction({ signature: Buffer.alloc(64, 7) });

describe("the page is loaded again between the deposit and its order", () => {
  beforeEach(() => { vi.clearAllMocks(); sessionStorage.clear(); __clearToastsForTest(); }); afterEach(() => cleanup());
  const later = (n: number) => { const real = Date.now(); vi.spyOn(Date, "now").mockReturnValue(real + n); };
  afterEach(() => vi.restoreAllMocks());
  /** Long, with $100 from the wallet, and the page goes while the wallet is open; the next load finds `capital` and `seq` in the seat */
  const again = async (now: { capital: bigint; seq?: bigint; none?: true; /** the first trade here: there is no seat before the deposit */ first?: true; /** the deposit's transaction writes this browser's key too */ key?: true; /** the page went before the wallet answered */ unsigned?: true; /** the slot of the seat that the next load reads */ seen?: bigint; /** what the chain has of the signed transaction */ tx?: null | { confirmationStatus: string; err: unknown }; asked?: () => Promise<null | { confirmationStatus: string; err: unknown } | undefined>; history?: () => Promise<{ signature: string; slot: number; err: unknown }[]> }, wait = 0, amount = 100n) => {
    const t = setup(), seats = mockState.readSeatView.getMockImplementation()!; world = t; if (now.first) { t.itemA.seat = null; mockState.readSeatView.mockImplementation(async () => null); }
    const first = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap }); await waitFor(() => now.first ? expect(first.result.current.view).toBeNull() : expect(first.result.current.view).toBeTruthy());
    if (now.tx !== undefined) mockState.tx = now.tx; if (now.asked) mockState.asked = now.asked; if (now.history) mockState.history = now.history;
    mockState.runPlan.mockImplementation((...a: unknown[]) => { if (now.key) void (a.find((x) => typeof x === "function") as () => Promise<unknown>)(); if (!now.unsigned) void signs(a[0]); return new Promise(() => {}); }); act(() => { void first.result.current.trade({ buys: true, qty: 1n, worst: 1n, reduceOnly: false } as never, { amount: amount * U }); });
    await waitFor(() => expect(mockState.runPlan).toHaveBeenCalled()); first.unmount();
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!, n = JSON.parse(sessionStorage.getItem(k)!); sessionStorage.setItem(k, JSON.stringify({ ...n, by: "the load before" })); }
    if (wait) later(wait);
    let cap = now.capital; const was = seats; mockState.readSeatView.mockImplementation(async (...a: unknown[]) => { if (now.none) return null; const v = await (was as (...a: unknown[]) => Promise<{ seat: object; account: object }>)(...a); return { ...v, slot: now.seen ?? 100n, seat: { ...v.seat, seq: now.seq ?? 1n }, account: { ...v.account, capital: cap * U } }; });
    const Desk = () => { const d = useSeat(t.ctx, { ...t.itemA, seat: undefined }, async () => {}); desk = d; (lost as { useLostOrder?: (d: unknown) => void }).useLostOrder?.(d); return <p>{d.view === undefined ? "reading" : "read"}</p>; };
    const load = async () => { page = render(<><Desk /><Toaster /></>, { wrapper: wrap }); await screen.findByText("read"); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); return document.body.textContent!; };
    reload = async (c) => { cleanup(); cap = c; return load(); }; return load();
  };
  let desk: ReturnType<typeof useSeat>, world: ReturnType<typeof setup>, page: ReturnType<typeof render>;
  /** the same tab loaded once more, with `capital` in the seat by now */
  let reload: (capital: bigint) => Promise<string>;
  it("the deposit is in: said, with what to do", async () => {
    const text = await again({ capital: 600n }); expect(mockState.of).toBe(deriveSeat(world.riskProg, world.itemA.riskCfg, world.walletA)[0].toBase58()); expect(text).toContain("The order was not sent.The page was loaded again before the order went out, so nothing was opened."); expect(text).toContain("Your $100.00 is in this market and waits for you: the next order uses it first, or send it to your wallet."); expect(text).not.toMatch(/deposit|withdraw/i); expect(sessionStorage.length).toBe(0);
  });
  // the program numbers a new seat from its opening slot times 2^16, never from 0 (read on the chain: 150,076 -> 9,835,380,736)
  it("the first trade here: the deposit opened the seat, and that is said too", async () => { expect(await again({ capital: 100n, seq: 9_835_380_736n, first: true, history: async () => [DEPOSIT] })).toContain("The order was not sent.The page was loaded again before the order went out, so nothing was opened. Your $100.00 is in this market and waits for you"); expect(sessionStorage.length).toBe(0); });
  it("the first trade here, and its order went out: nothing is said", async () => { expect(await again({ capital: 100n, seq: 9_835_380_737n, first: true })).toBe("read"); expect(sessionStorage.length).toBe(0); });
  it("the deposit also wrote this browser's key, which takes one number: that is not an order, and the money is still said", async () => { expect(await again({ capital: 600n, seq: 2n, key: true })).toContain("The order was not sent."); });
  it("... and an order after that key is one: nothing is said", async () => { expect(await again({ capital: 590n, seq: 3n, key: true })).toBe("read"); expect(sessionStorage.length).toBe(0); });
  it("the order did go out: nothing is said", async () => { expect(await again({ capital: 590n, seq: 2n })).toBe("read"); expect(sessionStorage.length).toBe(0); });
  it("the deposit is not there yet: nothing is said, and the note waits", async () => { expect(await again({ capital: 500n })).toBe("read"); expect(sessionStorage.length).toBe(1); });
  it("it never came, and the chain has no such transaction: the note goes without a word, asked twice", async () => { expect(await again({ capital: 500n, tx: null }, 100_000)).toBe("read"); await waitFor(() => expect(sessionStorage.length).toBe(0), { timeout: 4_000 }); expect(document.body.textContent).toBe("read"); });
  // rw-notes4273-1231-r1, W2: the page's read of the seat can be older than the deposit the chain has just confirmed
  it("the chain has it, long after, and the page's read is still from before: the note stays, and the next load that shows the money says it", async () => {
    expect(await again({ capital: 500n }, 100_000)).toBe("read"); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(sessionStorage.length).toBe(1);
    expect(await reload(600n)).toContain("The order was not sent."); expect(sessionStorage.length).toBe(0);
  });
  // W1: the notice sends the reader to press again, and what it says is over with that press
  for (const [what, amount] of [['"Deposit and long"', { amount: 50n * U }], ["an order from what is there", undefined]] as const) it(`the next press (${what}) takes the notice down`, async () => {
    expect(await again({ capital: 600n })).toContain("The order was not sent.");
    mockState.runPlan.mockImplementation(async (deps: unknown) => { await signs(deps); return new Promise(() => {}); });
    await goodKey(); act(() => { void desk.trade(ORDER, amount); });
    await waitFor(() => expect(document.body.textContent).not.toContain("The order was not sent."));
    // the new "Deposit and long" keeps its own note; an order leaves none
    expect(sessionStorage.length).toBe(amount ? 1 : 0);
  });
  const ORDER = { buys: true, qty: 1n, worst: 1n, reduceOnly: false } as never;
  /** this browser has a key that the seat takes, and the price servers hear the order */
  const goodKey = async () => {
    const key = Keypair.generate().publicKey, { browserKeys } = await import("@/lib/engine/addons/seat/keys"), was = mockState.readSeatView.getMockImplementation() as (...a: unknown[]) => Promise<{ seat: object }>;
    await browserKeys().put(deriveSeat(world.riskProg, world.itemA.riskCfg, world.walletA)[0].toBase58(), { publicKey: key, sign: async () => new Uint8Array(64) } as never);
    mockState.readSeatView.mockImplementation(async (...a: unknown[]) => { const v = await was(...a); return { ...v, seat: { ...v.seat, keys: [{ place: 0, key, end: 1_000_000n }] } }; });
    Object.assign(mockState.lane, { send: vi.fn((_d: unknown, _o: unknown, _k: unknown, stage: (s: "sent") => void) => { stage("sent"); return new Promise(() => {}); }) });
  };
  const SAID = "The order was not sent.", OLD = () => JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!) as { by: string; amount: string };
  it("a wallet that sends by itself takes the notice down as soon as it is asked", async () => {
    expect(await again({ capital: 600n })).toContain(SAID);
    mockState.wallet!.signTransaction = undefined as never; Object.assign(mockState.wallet!, { signAndSendTransaction: () => new Promise(() => {}) });
    mockState.runPlan.mockImplementation((deps: { wallet: { signAndSendTransaction: (t: unknown) => Promise<unknown> } }) => deps.wallet.signAndSendTransaction({}));
    act(() => { void desk.trade(ORDER, { amount: 50n * U }); });
    await waitFor(() => expect(document.body.textContent).not.toContain(SAID));
  });
  it("a press that the price servers cannot take leaves the notice", async () => {
    expect(await again({ capital: 600n })).toContain(SAID);
    Object.assign(mockState.lane, { state: () => ({ alive: 0, away: true, slot: 100n, prices: [], capUsd: null, minUsd: null }) });
    await act(async () => { await desk.trade(ORDER); await sleep(); });
    expect(mockState.runPlan).toHaveBeenCalledTimes(1); expect(document.body.textContent).toContain(SAID);
  });
  it("a \"Deposit and long\" that the wallet turns down leaves the notice", async () => {
    expect(await again({ capital: 600n })).toContain(SAID);
    mockState.wallet!.signTransaction = async () => { throw new Error("User rejected the request."); };
    mockState.runPlan.mockImplementation((deps: unknown) => signs(deps));
    await act(async () => { await desk.trade(ORDER, { amount: 50n * U }); await sleep(); });
    expect(document.body.textContent).toContain(SAID); expect(sessionStorage.length).toBe(0);
  });
  for (const [what, how] of [["an order that this device may not sign", "order"], ["a \"Deposit and long\" that stops before the wallet", "plan"], ["a \"Deposit and long\" that the wallet turns down", "no"]] as const) it(`${what} keeps the note of a deposit still on its way`, async () => {
    expect(await again({ capital: 500n })).toBe("read"); expect(OLD().by).toBe("the load before");
    if (how === "no") mockState.wallet!.signTransaction = async () => { throw new Error("User rejected the request."); };
    mockState.runPlan.mockImplementation(how === "plan" ? async () => { throw new Error("The rent could not be read."); } : (deps: unknown) => signs(deps));
    await act(async () => { await desk.trade(ORDER, how === "order" ? undefined : { amount: 50n * U }); await sleep(); });
    expect(OLD().by).toBe("the load before"); expect(OLD().amount).toBe(`${100n * U}`);
  });
  // money is money: after anything else on the seat, none of what is there is told as this deposit's
  it("something else went through after the deposit (paid out, other money paid in): nothing is said", async () => {
    expect(await again({ capital: 560n, history: async () => [{ ...AFTER, signature: "paid-in", slot: 170 }, AFTER] })).toBe("read"); expect(sessionStorage.length).toBe(0);
  });
  it("the first trade here, and the account was closed and opened again since: nothing is said", async () => {
    expect(await again({ capital: 100n, seq: 9_835_446_272n, first: true, history: async () => [AFTER, DEPOSIT] })).toBe("read"); expect(sessionStorage.length).toBe(0);
  });
  it("no node behind the seat that was read is asked for the history", async () => { expect(await again({ capital: 600n, seen: 130n })).toContain(SAID); expect(mockState.from).toBe(130); });
  it("what went through before the deposit does not count", async () => { expect(await again({ capital: 600n, history: async () => [{ ...AFTER, signature: "opened", slot: 50 }] })).toContain(SAID); });
  it("a transaction that failed after the deposit changes nothing", async () => {
    expect(await again({ capital: 600n, history: async () => [{ ...AFTER, err: { InstructionError: [0, "x"] } }] })).toContain(SAID);
    expect(mockState.from).toBe(101); // the deposit's slot: no node behind it answers
  });
  it("a node whose history cannot be asked: the note stays and is told once it answers", async () => {
    let answers = false; // not "the first call fails": the page reads this history for other things too
    expect(await again({ capital: 600n, history: () => (answers ? Promise.resolve([]) : Promise.reject(new Error("429"))) })).toBe("read"); expect(sessionStorage.length).toBe(1);
    answers = true;
    await waitFor(() => expect(document.body.textContent).toContain(SAID), { timeout: 8_000 });
  }, 15_000);
  it("a node that takes 3 s is waited for, and the deposit is told", async () => {
    expect(await again({ capital: 600n, asked: () => new Promise((r) => setTimeout(() => r(undefined), 3_000)) })).toBe("read");
    await waitFor(() => expect(document.body.textContent).toContain(SAID), { timeout: 8_000 });
  }, 15_000);
  it("a node that takes 3 s for each of its two answers is waited for", async () => {
    const slow = <T,>(v: T) => () => new Promise<T>((r) => setTimeout(() => r(v), 3_000));
    expect(await again({ capital: 600n, asked: slow(undefined), history: slow([]) })).toBe("read");
    await waitFor(() => expect(document.body.textContent).toContain(SAID), { timeout: 10_000 });
  }, 20_000);
  // what is up stays only while the account reads as it did when it was said
  type Read = { seat: object; account: { capital: bigint } } | null;
  const nowReads = (change: (v: NonNullable<Read>) => Read) => { const was = mockState.readSeatView.getMockImplementation() as (...a: unknown[]) => Promise<NonNullable<Read>>; mockState.readSeatView.mockImplementation(async (...a: unknown[]) => change(await was(...a))); };
  const has = (capital: bigint) => (v: NonNullable<Read>): Read => ({ ...v, account: { ...v.account, capital: capital * U } });
  for (const [what, change] of [["once the money has left", has(500n)], ["when part of it has left", has(560n)], ["when other money has come in", has(650n)], ["when the account is closed", (): Read => null], ["when another order number is on the seat", (v: NonNullable<Read>): Read => ({ ...v, seat: { ...v.seat, seq: 2n } })]] as const) it(`a notice that is up comes down ${what}, also while no node answers a question`, async () => {
    expect(await again({ capital: 600n })).toContain(SAID);
    mockState.history = () => Promise.reject(new Error("429")); mockState.asked = () => Promise.reject(new Error("429"));
    nowReads(change); await waitFor(() => expect(document.body.textContent).not.toContain(SAID), { timeout: 8_000 });
  }, 15_000);
  it("... and stays while the account reads as it did", async () => {
    expect(await again({ capital: 600n })).toContain(SAID);
    let reads = 0; nowReads((v) => { reads++; return v; });
    await waitFor(() => expect(reads).toBeGreaterThan(0), { timeout: 8_000 }); await act(async () => { await sleep(); }); expect(document.body.textContent).toContain(SAID);
  }, 15_000);
  it("a notice that is up goes when its page is left", async () => {
    expect(await again({ capital: 600n })).toContain(SAID);
    page.rerender(<><p>elsewhere</p><Toaster /></>);
    await waitFor(() => expect(document.body.textContent).not.toContain(SAID));
  });
  for (const op of [16, 21, 22, 23]) it(`a closing that anybody may send (op ${op}) does not silence it`, async () => {
    const closed = async () => { mockState.op = op; return [AFTER]; };
    expect(await again({ capital: 600n, history: closed })).toContain(SAID);
  });
  it("an answer that arrives after the page is gone changes nothing: the note stays", async () => {
    let answer!: () => void; const held = new Promise<undefined>((r) => { answer = () => r(undefined); });
    expect(await again({ capital: 600n, asked: () => held })).toBe("read");
    cleanup(); await act(async () => { answer(); await sleep(); }); expect(sessionStorage.length).toBe(1);
  });
  // W5: "twice in a row", a note with no signature, and a page with no connection
  it("nothing there, then a question that fails, then nothing there: that is not twice in a row, and the note stays", async () => {
    let n = 0; const say = [() => Promise.resolve(null), () => Promise.reject(new Error("429")), () => Promise.resolve(null)];
    expect(await again({ capital: 600n, asked: () => (say[n++] ?? (() => Promise.resolve(undefined)))() }, 100_000)).toBe("read");
    await waitFor(() => expect(document.body.textContent).toContain("The order was not sent."), { timeout: 12_000 }); expect(n).toBeGreaterThan(3);
  }, 20_000);
  it("no signature (the page went before the wallet answered): there is nothing to ask about, and the note goes once it is old", async () => { expect(await again({ capital: 500n, unsigned: true }, 100_000)).toBe("read"); expect(sessionStorage.length).toBe(0); });
  it("with no connection the chain is not asked: that is a failure, not a no", async () => { const item = setup().itemA, { result } = renderHook(() => useSeat(null, item, async () => {}), { wrapper: wrap }); await expect(result.current.confirmed(["x"])).rejects.toThrow(); });
  // rw-release4268-1231-r2, S2: one number on the chain says nothing about whose it was. Only the deposit's own transaction does
  for (const [what, how] of [["the wallet's window was left open", { unsigned: true as const }], ["it was signed and the chain has no such transaction", { tx: null }], ["it is only processed yet", { tx: { confirmationStatus: "processed", err: null } }], ["it failed on the chain", { tx: { confirmationStatus: "confirmed", err: { InstructionError: [0, "x"] } } }]] as const) {
    it(`${what}, and another device's order took one number: nothing says this order was not sent`, async () => { expect(await again({ capital: 600n, seq: 2n, key: true, ...how })).toBe("read"); expect(sessionStorage.length).toBe(1); });
    it(`${what}, and money came in another way: it is not called this press's`, async () => { expect(await again({ capital: 600n, ...how })).toBe("read"); expect(sessionStorage.length).toBe(1); });
  }
  it("... and the note goes without a word once it is too old, and asked twice", async () => { expect(await again({ capital: 600n, seq: 2n, key: true, tx: null }, 100_000)).toBe("read"); await waitFor(() => expect(sessionStorage.length).toBe(0), { timeout: 4_000 }); expect(document.body.textContent).toBe("read"); });
  // rw-release4268-1231-r3, T1: the question about the old deposit is still open when the next press is made
  it("a press made while the old deposit is still asked about: nothing of the old one is said, and the new press keeps its note", async () => {
    let answer!: () => void; const held = new Promise<undefined>((r) => { answer = () => r(undefined); });
    expect(await again({ capital: 600n, asked: () => held })).toBe("read");
    mockState.runPlan.mockImplementation(() => new Promise(() => {})); act(() => { void desk.trade({ buys: true, qty: 1n, worst: 1n, reduceOnly: false } as never, { amount: 50n * U }); });
    await waitFor(() => expect(JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!).amount).toBe(`${50n * U}`));
    await act(async () => { answer(); await new Promise((r) => setTimeout(r, 30)); });
    expect(document.body.textContent).not.toContain("The order was not sent."); expect(sessionStorage.length).toBe(1); expect(JSON.parse(sessionStorage.getItem(sessionStorage.key(0)!)!).amount).toBe(`${50n * U}`);
  });
  // T2: "could not be asked" is not "not there", and one empty answer is not the last word
  for (const [what, times, first] of [["the chain could not be asked, twice", 2, () => Promise.reject(new Error("429"))], ["the node had nothing of it yet", 1, () => Promise.resolve(null)], ["the node took the question and never answered", 1, () => new Promise<null>(() => {})]] as const) it(`long after the press ${what}: the note stays, and the next answer is told`, async () => {
    let n = 0; expect(await again({ capital: 600n, asked: () => (n++ < times ? first() : Promise.resolve(undefined)) }, 100_000)).toBe("read"); expect(sessionStorage.length).toBe(1);
    await waitFor(() => expect(document.body.textContent).toContain("The order was not sent."), { timeout: 8_000 }); expect(sessionStorage.length).toBe(0); expect(n).toBeGreaterThan(times); // told by a later question, not by the one that gave nothing
  }, 15_000);
  // S3: the note that is written again once the deposit is in keeps the number that the key write took
  it("a press that fails while the page is there leaves no note", async () => {
    const t = setup(), { result } = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap }); await waitFor(() => expect(result.current.view).toBeTruthy());
    mockState.runPlan.mockRejectedValue(new Error("User rejected the request.")); await act(async () => { await result.current.trade({ buys: true, qty: 1n, worst: 1n, reduceOnly: false } as never, { amount: 100n * U }); }); expect(mockState.runPlan).toHaveBeenCalledTimes(1); expect(sessionStorage.length).toBe(0);
  });
  it("reloading after the deposit landed while servers stay silent during fill() still reports the money behind the position once the order window passes", async () => {
    const t = setup(), seats = mockState.readSeatView.getMockImplementation()!;
    let cap = 500n * U, keys: { place: number; key: PublicKey; end: bigint }[] = [];
    const heldPos = [{ side: "long" as const, size: U, notional: 100n * U, entry: 100n * U }];
    mockState.readSeatView.mockImplementation(async (...a: unknown[]) => {
      const v = await (seats as (...a: unknown[]) => Promise<{ seat: object; account: object }>)(...a);
      return { ...v, seat: { ...v.seat, keys }, account: { ...v.account, capital: cap, equity: cap, positions: heldPos } };
    });
    t.itemA.seat = { ...t.itemA.seat, account: { ...t.itemA.seat.account, positions: heldPos } };
    const sent = vi.fn((_d: unknown, _o: unknown, _k: unknown, stage: (s: "sent") => void) => { stage("sent"); return new Promise(() => {}); });
    mockState.lane = { ...mockState.lane, send: sent };
    mockState.runPlan.mockImplementation(async () => ({ signature: "allow-1", plan: { label: "allow" } }));
    const first = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap });
    await waitFor(() => expect(first.result.current.view).toBeTruthy());
    await act(async () => { await first.result.current.enter(0n, true); });
    keys = [{ place: 0, key: first.result.current.myKey!, end: 1_000_000n }];
    mockState.runPlan.mockImplementation(async (deps: unknown) => { await signs(deps); cap = 600n * U; return { signature: "dep-1", plan: { label: "dep" } }; });
    act(() => { void first.result.current.trade({ buys: true, qty: 1n, worst: 1n, reduceOnly: false } as never, { amount: 100n * U }); });
    await waitFor(() => expect(sent).toHaveBeenCalled());
    first.unmount();
    expect(sessionStorage.length).toBe(1);
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!, n = JSON.parse(sessionStorage.getItem(k)!); sessionStorage.setItem(k, JSON.stringify({ ...n, by: "the load before" })); }
    // while the order may still land (5 s < 20 s), reload does not prematurely say it failed
    later(5_000);
    const Desk = () => { const d = useSeat(t.ctx, { ...t.itemA, seat: undefined }, async () => {}); (lost as { useLostOrder?: (d: unknown) => void }).useLostOrder?.(d); return <><p>{d.view === undefined ? "reading" : "read"}</p><Toaster /></>; };
    const early = render(<Desk />, { wrapper: wrap }); await screen.findByText("read"); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.body.textContent).toBe("read"); expect(sessionStorage.length).toBe(1);
    early.unmount();
    // once the order window has passed (25 s > 20 s), the added USDC behind the position is reported
    later(25_000);
    render(<Desk />, { wrapper: wrap }); await screen.findByText("read"); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.body.textContent).toContain("Your $100.00 is in and stands behind your position now.");
    expect(sessionStorage.length).toBe(0);
  });
  it("the deposit wrote the key and its order was out at the reload: once the order window passes, the order is said not to have gone through", async () => {
    const t = setup(), seats = mockState.readSeatView.getMockImplementation()!;
    let cap = 500n * U, seq = 1n, keys: { place: number; key: PublicKey; end: bigint }[] = [];
    mockState.readSeatView.mockImplementation(async (...a: unknown[]) => { const v = await (seats as (...a: unknown[]) => Promise<{ seat: object; account: object }>)(...a); return { ...v, seat: { ...v.seat, keys, seq }, account: { ...v.account, capital: cap, equity: cap } }; });
    const sent = vi.fn((_d: unknown, _o: unknown, _k: unknown, stage: (s: "sent") => void) => { stage("sent"); return new Promise(() => {}); });
    mockState.lane = { ...mockState.lane, send: sent };
    mockState.runPlan.mockImplementation(async () => ({ signature: "allow-1", plan: { label: "allow" } }));
    const first = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap });
    await waitFor(() => expect(first.result.current.view).toBeTruthy());
    await act(async () => { await first.result.current.enter(0n, true); });
    keys = [{ place: 0, key: first.result.current.myKey!, end: 1_000_000n }];
    mockState.runPlan.mockImplementation(async (deps: unknown, _: string, plan: () => Promise<unknown>) => { await plan(); await signs(deps); cap = 600n * U; seq = 2n; return { signature: "dep-1", plan: { label: "dep" } }; });
    act(() => { void first.result.current.trade({ buys: true, qty: 1n, worst: 1n, reduceOnly: false } as never, { amount: 100n * U }); });
    await waitFor(() => expect(sent).toHaveBeenCalled());
    first.unmount();
    for (let i = 0; i < sessionStorage.length; i++) { const k = sessionStorage.key(i)!, n = JSON.parse(sessionStorage.getItem(k)!); sessionStorage.setItem(k, JSON.stringify({ ...n, by: "the load before" })); }
    later(25_000);
    const Desk = () => { const d = useSeat(t.ctx, { ...t.itemA, seat: undefined }, async () => {}); (lost as { useLostOrder?: (d: unknown) => void }).useLostOrder?.(d); return <><p>{d.view === undefined ? "reading" : "read"}</p><Toaster /></>; };
    render(<Desk />, { wrapper: wrap }); await screen.findByText("read"); await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(document.body.textContent).toContain("The order did not go through.");
  });
});

describe("what the header asks for on every page", () => {
  it("the scan for loss buffers is rare for a wallet that has none, and as before for one that has, or whose answer is not whole", async () => {
    const { bufferPoll } = await import("@/components/lean/addons/BufferPanel");
    expect([bufferPoll({ rows: [], unread: 0 }), bufferPoll({ rows: [{}], unread: 0 }), bufferPoll({ rows: [{ request: {} }], unread: 0 }), bufferPoll({ rows: [], unread: 1 }), bufferPoll()]).toEqual([600_000, 60_000, 10_000, 60_000, 60_000]);
  });
  it("and it is rare from the first answer on, not only after another minute", async () => {
    vi.useFakeTimers(); try {
      const { useBuffers } = await import("@/components/lean/addons/BufferPanel"); const me = k(), ctx = {} as never, cache = new Map(), Own = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => cache }}>{children}</SWRConfig>;
      mockBuffers.mockClear(); renderHook(() => useBuffers(ctx, me), { wrapper: Own });
      await act(async () => { await vi.advanceTimersByTimeAsync(10); }); expect(mockBuffers).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(590_000); }); expect(mockBuffers).toHaveBeenCalledTimes(1);
      await act(async () => { await vi.advanceTimersByTimeAsync(20_000); }); expect(mockBuffers).toHaveBeenCalledTimes(2);
    } finally { cleanup(); vi.useRealTimers(); }
  });
});

describe("after a transaction of one's own the page's figures are read again", () => {
  afterEach(() => { cleanup(); vi.useRealTimers(); });
  it("a balance that the proxy answered from the second before is right within seconds, not after a minute", async () => {
    mockState.wallet = null; vi.useFakeTimers(); let reads = 0; const Balance = () => <p>{useSWR(["lp-liquidity", "x"], async () => (++reads <= 2 ? "$1,018.89" : "$968.89"), { refreshInterval: poll.LEAN_SLOW_POLL_MS, revalidateOnFocus: false, dedupingInterval: 0 }).data ?? "…"}</p>;
    const { sendPlan } = await import("@/lib/engine/send"); render(<SWRConfig value={{ provider: () => new Map() }}><LeanAppProvider><Balance /></LeanAppProvider></SWRConfig>);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); }); expect(screen.getByText("$1,018.89")).toBeTruthy();
    await act(async () => { await sendPlan({ connection: {} as never, wallet: {} as never, plan: { label: "take out", instructions: [], signers: [] } as never }); await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText("$968.89")).toBeTruthy(); expect(reads).toBe(3);
  });
});
