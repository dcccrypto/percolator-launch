/** Review round 3 on #4051 (F1..F5): rcTradeFlow limit matrix, wording, launcher own-record resume, empty-vault deposit floor. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { rcTradeFlow } from "@/lib/engine/addons/views/rc";
import { quoteFor, NO_PRICES_LINE, NO_POSITION_READ_LINE } from "@/lib/engine/addons/views/quote";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import { launchMarketFlow } from "@/lib/engine/addons/launcher/flows";
import { newLaunchSession, DEFAULT_LAUNCH } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, loadLaunches } from "@/lib/engine/addons/launcher/store";
import { LeanAdapter } from "@/lib/engine/lean";
import { fixtureLimits } from "./limits-fixture";

vi.mock("@/lib/engine/addons/launcher/plans", async (orig) => {
  const m = await orig<typeof import("@/lib/engine/addons/launcher/plans")>();
  return { ...m, launchEnv: async () => ({ launcher: (globalThis as never as { __L: PublicKey }).__L, cfgKey: (globalThis as never as { __C: PublicKey }).__C }), buildLaunchPlans: () => [{ label: "create", instructions: [], signers: [] }, { label: "x", instructions: [], signers: [] }] };
});

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

describe("F1/F2: rcTradeFlow decides the limit from the fresh read with the rule the card uses", () => {
  const cfgAddress = k(), owner = k(), account = k();
  const at = (signed: bigint | null, over: Partial<LimitsInput> = {}): LimitsInput => ({ ...fixtureLimits, ...over, taker: signed === null ? undefined : { signed, recSigned: signed } });
  async function run(input: LimitsInput, a: { buys: boolean; qty: bigint; limitPx?: bigint }) {
    const sent: Array<{ limitPx?: bigint; qty: bigint }> = [];
    const d = {
      ctx: { lean: { findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" }, dep: {} } as never,
      wallet: { publicKey: owner } as never, sender: (async () => ({ signature: "sig" })) as never, sleep: async () => {},
    };
    const io = { read: (async () => ({ input, marketAddress: k() })) as never, plan: (async (_c: unknown, p: { limitPx?: bigint; qty: bigint }) => { sent.push({ limitPx: p.limitPx, qty: p.qty }); return { label: "x", signers: [], instructions: [] }; }) as never };
    const r = await rcTradeFlow(d as never, { cfgAddress, ...a }, io).then(() => null, (e: Error) => e);
    return { sent, err: r };
  }
  it("flat open: a limit (the card's, else derived from the read)", async () => {
    let r = await run(at(null), { buys: true, qty: 2n * U, limitPx: 123n });
    expect(r.sent).toEqual([{ limitPx: 123n, qty: 2n * U }]);
    r = await run(at(null), { buys: true, qty: 2n * U });
    expect(r.sent[0].limitPx).toBe(quoteFor(at(null), true, 2n * U)!.limitPx);
  });
  it("partial reduce and exact close: no limit", async () => {
    let r = await run(at(5n * U), { buys: false, qty: 2n * U, limitPx: 1n });
    expect(r.err).toBeNull(); expect(r.sent[0].limitPx).toBeUndefined();
    r = await run(at(5n * U), { buys: false, qty: 5n * U });
    expect(r.err).toBeNull(); expect(r.sent[0].limitPx).toBeUndefined();
    r = await run(at(-5n * U), { buys: true, qty: 5n * U });
    expect(r.sent[0].limitPx).toBeUndefined();
  });
  it("flip (larger than the position): a limit, the card's or derived", async () => {
    let r = await run(at(1n * U), { buys: false, qty: 10n * U, limitPx: 99n });
    expect(r.err).toBeNull(); expect(r.sent[0].limitPx).toBe(99n);
    r = await run(at(1n * U), { buys: false, qty: 10n * U });
    expect(r.err).toBeNull(); expect(r.sent[0].limitPx).toBe(quoteFor(at(1n * U), false, 10n * U)!.limitPx);
    expect(r.sent[0].limitPx).toBeGreaterThan(0n);
    r = await run(at(-1n * U), { buys: true, qty: 10n * U });
    expect(r.sent[0].limitPx).toBe(quoteFor(at(-1n * U), true, 10n * U)!.limitPx);
  });
  it("stale card classed an open as a reduction (no limit passed, wallet now flat): the limit comes from the fresh read", async () => {
    const r = await run(at(null), { buys: false, qty: 3n * U });
    expect(r.err).toBeNull();
    expect(r.sent[0].limitPx).toBe(quoteFor(at(null), false, 3n * U)!.limitPx);
  });
  it("the fresh read refuses a quote for an opening order: a plain line, nothing sent", async () => {
    const big = 1_000_000n * U;
    expect(quoteFor(at(null), true, big)).toBeNull();
    const r = await run(at(null), { buys: true, qty: big });
    expect(r.sent).toEqual([]);
    expect(r.err?.message).toMatch(/could not be priced/);
    const f = await run(at(1n * U), { buys: false, qty: big });
    expect(f.sent).toEqual([]); expect(f.err).not.toBeNull();
  });
});

describe("F3: the unavailable-read lines do not promise Close works", () => {
  it("both lines say Close is off too and what to do", () => {
    for (const l of [NO_PRICES_LINE, NO_POSITION_READ_LINE]) { expect(l).not.toMatch(/Close position still works/); expect(l).toMatch(/Close are off/); expect(l).toMatch(/wait/i); }
  });
});

describe("F4: 'address already in use' on step 1 re-checks the record before dropping the session", () => {
  const launcher = k(), cfgKey = k(), creator = k();
  (globalThis as never as { __L: PublicKey }).__L = launcher; (globalThis as never as { __C: PublicKey }).__C = cfgKey;
  const inputs = { feed: { label: "BTC", symbol: "BTC", feed: k(), feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, initPrice: 100_000_000n, ...DEFAULT_LAUNCH };
  const mkRec = (market: PublicKey, c: PublicKey, owner = launcher) => { const b = Buffer.alloc(companions.launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = 0; market.toBuffer().copy(b, 40); c.toBuffer().copy(b, 72); return { owner, data: b }; };
  const inUse = () => Object.assign(new Error("Transaction simulation failed"), { logs: ["Allocate: account Address { address: X, base: None } already in use"] });
  it("our own record (landed, earlier read lagged): step 2 is sent and the session finishes", async () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs as never, creator);
    let reads = 0, sends = 0;
    // the resume read lags (nothing there); the re-check after the refusal sees our record
    const conn = { getMultipleAccountsInfo: async () => [++reads === 1 ? null : mkRec(s.market.publicKey, creator)] };
    const sender = async () => { if (++sends === 1) throw inUse(); return { signature: "s2" }; };
    const ctx = { conn, lean: { isTransientError: () => false, explainError: () => "x" }, dep: {} };
    const r = await launchMarketFlow({ ctx: ctx as never, wallet: { publicKey: creator } as never, sender: sender as never, sleep: async () => {} }, inputs as never, s, store);
    expect(sends).toBe(2); expect(s.done[0]).toBe(true); expect(JSON.stringify(r.signatures)).toContain("s2");
  });
  it("a dusted / foreign account at the address: the session is dropped with the plain line", async () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs as never, creator);
    const conn = { getMultipleAccountsInfo: async () => [{ owner: k(), data: Buffer.alloc(0) }] };
    const sender = async () => { throw inUse(); };
    const ctx = { conn, lean: { isTransientError: () => false, explainError: () => "x" }, dep: {} };
    await expect(launchMarketFlow({ ctx: ctx as never, wallet: { publicKey: creator } as never, sender: sender as never, sleep: async () => {} }, inputs as never, s, store)).rejects.toThrow(/already|in use|start/i);
    expect(loadLaunches(store, cfgKey, creator)).toHaveLength(0);
  });
});

describe("F5: an empty vault's deposit floor is the program's first-deposit mint less the tolerance", () => {
  const adapter = (state: object, nav = 0n) => { const a = Object.create(LeanAdapter.prototype) as LeanAdapter; (a as unknown as { client: unknown }).client = { getVault: async () => ({ state, nav }) }; return a; };
  it("T = 0: (amount - 1000) less 1%, not 1", async () => {
    const a = adapter({ totalShares: 0n });
    const amount = 5_000_000n, minted = amount - 1000n;
    expect(await a.vaultMinSharesOut(amount)).toBe(minted - (minted * 100n) / 10_000n);
  });
  it("T = 0 and an amount the program refuses (<= the dead shares, below minDeposit): refused, not sent", async () => {
    await expect(adapter({ totalShares: 0n }).vaultMinSharesOut(1000n)).rejects.toThrow(/not sent/);
    await expect(adapter({ totalShares: 0n, minDeposit: 10_000_000n }).vaultMinSharesOut(5_000_000n)).rejects.toThrow(/not sent/);
  });
});
