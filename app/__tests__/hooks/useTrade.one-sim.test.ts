/**
 * J10 r2 one-simulation first build and the prefetch safety contract (council job910-4034 F2/F4/F7/F8).
 * Harness copied from useTrade.prefetch-verify.test.ts; the mocked sendTxWaiting runs preSignCheck like lib/tx.ts and can refuse before or after it.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { __setDevnetV21ForTest } from "@/lib/v21/flag";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { __resetLotRegistryForTest, observeLotExp } from "@/lib/v22/lot-registry";
import { LAYOUT_V22, WRAPPER_ACCOUNT_MAGIC, ACCOUNT_KIND } from "@/lib/v22/sdk";
import type { TradeSnapshot, TradeTerms } from "@/lib/v22/trade-snapshot";

type Stamped = TradeSnapshot & { __terms: TradeTerms; __busy: bigint | null };
type Built = { params: { takerId: TradeTerms["takerId"]; lpId: TradeTerms["lpId"]; marketId: bigint; feeBps: bigint | undefined; levGuard: boolean }; ixs: TransactionInstruction[] };

const mocks = vi.hoisted(() => ({
  planTakerCrank: vi.fn(),
  planTradeRefresh: vi.fn(),
  useConnectionCompat: vi.fn(),
  useWalletCompat: vi.fn(),
  useSlabState: vi.fn(),
  sendTx: vi.fn(),
  sendTxWaiting: vi.fn(),
  simulateForGate: vi.fn(),
  isV17Account: vi.fn(),
  parsePortfolioV17: vi.fn(),
  deriveMatcherDelegate: vi.fn(),
  getLivePriceSnapshot: vi.fn(),
  fetchTradeFeeBps: vi.fn(),
  fresh: vi.fn(),
  read: vi.fn(),
  take: vi.fn(),
  busyLp: vi.fn(),
  planAllocatePrefix: vi.fn(),
  allocatePrefixForOrder: vi.fn(),
  sendLegGroups: vi.fn(),
  minSlot: vi.fn(),
  freshConn: { __freshRead: true } as unknown,
  built: [] as unknown[],
  walletAsks: [] as unknown[][],
}));

// Council job910-4034 F1: the post-click reads must go through the fresh-read Connection (lib/fresh-read.ts), never the shared one.
vi.mock("@/lib/fresh-read", () => ({ freshReadConnection: () => mocks.freshConn }));
vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: mocks.useConnectionCompat, useWalletCompat: mocks.useWalletCompat }));
vi.mock("@/components/providers/SlabProvider", () => ({ useSlabState: mocks.useSlabState }));
vi.mock("@/lib/tx", () => ({
  sendTx: mocks.sendTx,
  sendTxWaiting: mocks.sendTxWaiting,
  prewarmTxLanding: vi.fn(),
  simulateForGate: mocks.simulateForGate,
  // Carries what the real class derives (code, programId, err) so specFallback in useTrade can read them.
  SimulationRefusal: class SimulationRefusal extends Error {
    err: unknown; logs: string[]; code: number | null; programId: string | null;
    constructor(err: unknown, _logs?: unknown, _ixs?: unknown, o: { code?: number | null; programId?: string | null } = {}) {
      super(`Transaction simulation failed: ${JSON.stringify(err)}`);
      this.name = "SimulationRefusal";
      this.err = err; this.logs = []; this.code = o.code ?? null; this.programId = o.programId ?? null;
    }
  },
  buildBatchTx: vi.fn(),
  signAllCompat: vi.fn(),
  broadcastSignedTx: vi.fn(),
  getPriorityFee: vi.fn(),
}));
vi.mock("@/lib/market-lp", () => ({
  resolveMarketLp: vi.fn(async () => ({
    pubkey: new PublicKey(new Uint8Array(32).fill(13)),
    data: new Uint8Array(0),
    owner: new PublicKey(new Uint8Array(32).fill(14)),
    portfolioId: 1n,
    matcherProg: new PublicKey(new Uint8Array(32).fill(15)),
    matcherCtx: new PublicKey(new Uint8Array(32).fill(16)),
    matcherDelegate: new PublicKey(new Uint8Array(32).fill(17)),
    reason: "asset-admin",
  })),
}));
vi.mock("@/lib/v18-wire", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  fetchPortfolioIdentity: vi.fn(async () => ({ portfolioId: 2n, matcherSequence: 0n, positionEpoch: 0n })),
  fetchAssetMarketId: vi.fn(async () => 1n),
}));
vi.mock("@/lib/programAllowlist", () => ({ isKnownProgram: () => true, assertKnownProgram: () => {}, assertCanonicalMatcher: () => {} }));
vi.mock("@/lib/oraclePrice", () => ({ detectOracleMode: () => "admin", resolveMarketPriceE6: () => 1_000_000n }));
vi.mock("@/lib/priceStore/priceStore", () => ({ getLivePriceSnapshot: mocks.getLivePriceSnapshot }));
vi.mock("@percolatorct/sdk", async () => {
  const actual = await vi.importActual<typeof import("@percolatorct/sdk")>("@percolatorct/sdk");
  return { ...actual, isV17Account: mocks.isV17Account, parsePortfolioV17: mocks.parsePortfolioV17, deriveMatcherDelegate: mocks.deriveMatcherDelegate };
});
vi.mock("@/lib/owner-portfolio", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  findOwnerPortfolio: vi.fn(async () => new PublicKey(new Uint8Array(32).fill(21))),
}));
vi.mock("@/lib/v22/trade-refresh-wire", async (orig) => ({ ...((await orig()) as Record<string, unknown>), planTradeRefresh: mocks.planTradeRefresh }));
vi.mock("@/lib/v22/trade-refresh", async (orig) => ({ ...((await orig()) as Record<string, unknown>), marketAssetSlots: () => 1 }));
vi.mock("@/lib/limits/trade-fee-resolve", async (orig) => ({ ...((await orig()) as Record<string, unknown>), fetchTradeFeeBps: mocks.fetchTradeFeeBps }));
vi.mock("@/lib/v22/fresh-busy-fee", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  readFreshBusyFeeBps: mocks.fresh,
  busyFeeLpPortfolio: mocks.busyLp,
}));
vi.mock("@/lib/v22/trade-snapshot", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  readTradeSnapshot: mocks.read,
  takePrefetchedSnapshot: mocks.take,
  deriveTradeTerms: (s: Stamped) => s.__terms,
  busyFeeFromSnapshot: (s: Stamped) => s.__busy,
}));
vi.mock("@/lib/trade-ix", async (orig) => {
  const real = (await orig()) as typeof import("@/lib/trade-ix");
  return {
    ...real,
    buildTradeIxs: (p: Parameters<typeof real.buildTradeIxs>[0]) => {
      // The real builder with the guard tail off: PublicKey.findProgramAddressSync cannot run under jsdom (cross-realm TextEncoder bytes).
      // The levGuard value the hook passed is still recorded below, which is what the test asserts.
      const ixs = real.buildTradeIxs({ ...p, levGuard: false });
      mocks.built.push({ params: { takerId: p.takerId, lpId: p.lpId, marketId: p.marketId, feeBps: p.feeBps, levGuard: p.levGuard }, ixs });
      return ixs;
    },
  };
});
vi.mock("@/lib/taker-crank", async (orig) => ({ ...((await orig()) as Record<string, unknown>), planTakerCrank: mocks.planTakerCrank }));

vi.mock("@/lib/v21/allocate-prefix", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  allocatePrefixForOrder: mocks.allocatePrefixForOrder,
  planAllocatePrefix: mocks.planAllocatePrefix,
}));
vi.mock("@/lib/trade-leg-groups", async (orig) => ({ ...((await orig()) as Record<string, unknown>), sendLegGroups: mocks.sendLegGroups }));
vi.mock("@/lib/position-change", async (orig) => ({ ...((await orig()) as Record<string, unknown>), beforeTradeMinSlot: mocks.minSlot }));

import { useTrade } from "@/hooks/useTrade";
import { SimulationRefusal } from "@/lib/tx";

const programId = new PublicKey(new Uint8Array(32).fill(12));
const walletPk = new PublicKey(new Uint8Array(32).fill(11));
const takerPortfolio = new PublicKey(new Uint8Array(32).fill(21));
const LP_BUSY = new PublicKey(new Uint8Array(32).fill(77));

function market(lotExp: number): Uint8Array {
  const L = LAYOUT_V22;
  const d = new Uint8Array(L.marketGroupOff + L.marketGroupLen + L.assetSlotStride);
  const v = new DataView(d.buffer);
  v.setBigUint64(0, WRAPPER_ACCOUNT_MAGIC, true);
  v.setUint16(8, L.version, true);
  d[10] = ACCOUNT_KIND.Market;
  d[L.marketGroupOff + L.marketGroupLen + L.wrapperSlot.profileLotExp] = lotExp;
  return d;
}
const GUARD = { confirmedBusyFeeBps: 99n, direction: "long" as const, takerEffQ: 0n, sizeQ: 1_000_000n };

const TERMS_FRESH: TradeTerms = {
  takerId: { portfolioId: 2n, matcherSequence: 5n, positionEpoch: 1n },
  lpId: { portfolioId: 9n, matcherSequence: 6n, positionEpoch: 1n },
  marketId: 1n, feeBps: 135n, levGuard: true, hasActiveLegs: false,
  takerBeforeQ: 0n, beforePosQ: null, v21BeforeQ: null, beforeFull: null,
};

// "before:N" = refused before the wallet with the wrapper's Custom(N).
type Step = "ok" | "refuse-before" | "refuse-after" | `before:${number}`;
const mkRefusal = (code: number | null, pid: string | null = programId.toBase58()) =>
  new SimulationRefusal(code === null ? null : { InstructionError: [0, { Custom: code }] }, [], [], { code, programId: code === null ? null : pid });

const stamp = (terms: TradeTerms, o: { slot?: bigint; market?: Uint8Array } = {}): Stamped => ({
  keys: {} as never, slot: o.slot ?? 100n, startedAt: Date.now(), at: Date.now(), market: o.market ?? market(0), taker: null, lp: null, matcherCtx: null, guard: null, busyLp: null,
  __terms: terms, __busy: 50n,
});
const mkIx = (b: number) => new TransactionInstruction({ programId, keys: [], data: Buffer.from([b]) });
const IX_A = mkIx(0xa1);
const IX_B = mkIx(0xb2);
const CLOSE = { size: -1_000_000n };
const CLOSING_TERMS: TradeTerms = { ...TERMS_FRESH, hasActiveLegs: true, takerBeforeQ: 5_000_000n };

describe("useTrade one-simulation first build, prefetch safety (council job910-4034)", () => {
  let slabAddress = "";
  let seq = 190;
  let script: Step[] = [];
  beforeEach(() => {
    vi.clearAllMocks();
    for (const m of [mocks.sendTx, mocks.sendTxWaiting, mocks.fetchTradeFeeBps, mocks.planTakerCrank, mocks.fresh, mocks.read, mocks.take, mocks.busyLp, mocks.planAllocatePrefix, mocks.allocatePrefixForOrder, mocks.sendLegGroups, mocks.minSlot]) m.mockReset();
    mocks.built.length = 0;
    mocks.walletAsks.length = 0;
    script = [];
    // The wallet: refusal before preSignCheck = the gate refusing before the wallet; after = refusal once the wallet was reached.
    mocks.sendTxWaiting.mockImplementation(async (p: { preSignCheck?: () => Promise<void>; instructions: unknown[] }) => {
      const step = script.shift() ?? "ok";
      if (step === "refuse-before") throw new SimulationRefusal(null as never, [] as never, true as never);
      if (step.startsWith("before:")) throw mkRefusal(Number(step.slice(7)));
      await p.preSignCheck?.();
      if (step === "refuse-after") throw new SimulationRefusal(null as never, [] as never, true as never);
      mocks.walletAsks.push(p.instructions);
      return "order-sig";
    });
    mocks.sendTx.mockResolvedValue("crank-sig");
    mocks.fresh.mockResolvedValue(99n);
    mocks.fetchTradeFeeBps.mockResolvedValue(135n);
    mocks.planTakerCrank.mockResolvedValue("bundle");
    mocks.planAllocatePrefix.mockResolvedValue([IX_B]);
    mocks.allocatePrefixForOrder.mockResolvedValue([IX_A]);
    mocks.take.mockResolvedValue(null);
    mocks.busyLp.mockResolvedValue(undefined);
    mocks.read.mockImplementation(async () => stamp(TERMS_FRESH));
    slabAddress = new PublicKey(new Uint8Array(32).fill(seq++)).toBase58();
    __resetLotRegistryForTest();
    mocks.isV17Account.mockReturnValue(true);
    mocks.parsePortfolioV17.mockReturnValue({ owner: walletPk, legs: [{ active: true }] });
    mocks.deriveMatcherDelegate.mockReturnValue([new PublicKey(new Uint8Array(32).fill(17)), 254]);
    mocks.getLivePriceSnapshot.mockReturnValue({ priceUsd: 1, priceE6: 1_000_000n, price: 1, change24h: null, high24h: null, low24h: null, loading: false });
    mocks.simulateForGate.mockResolvedValue({ err: null, rpcFailed: false, logs: [], unitsConsumed: 300_000 });
    mocks.useConnectionCompat.mockReturnValue({ connection: {
      getProgramAccounts: vi.fn().mockResolvedValue([{ pubkey: takerPortfolio, account: { data: Buffer.from([1]) } }]),
      getAccountInfo: vi.fn().mockResolvedValue({ data: Buffer.alloc(64), owner: programId }),
      getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1 }),
    } });
    mocks.useWalletCompat.mockReturnValue({ publicKey: walletPk, connected: true });
    mocks.useSlabState.mockReturnValue({
      config: { oracleAuthority: PublicKey.default, indexFeedId: PublicKey.default, authorityPriceE6: 1_000_000n },
      accounts: [], raw: Buffer.from(market(0)), programId, wrapperConfigV17: { oracleMode: 0, tradeFeeBps: 30n }, refresh: vi.fn(), slabAddress,
    });
    __setDevnetV21ForTest(false);
    __setDevnetV22ForTest(true);
  });
  afterEach(() => {
    delete process.env.NEXT_PUBLIC_TRADE_ONE_SIM;
    delete process.env.NEXT_PUBLIC_TRADE_FAST_PATH;
    __setDevnetV21ForTest(null);
    __setDevnetV22ForTest(null);
  });

  async function runOrder(extra: Record<string, unknown> = {}): Promise<{ sig: string | null; err: unknown }> {
    observeLotExp(slabAddress, market(0));
    const { result, unmount } = renderHook(() => useTrade(slabAddress));
    let sig: string | null = null; let err: unknown = null;
    await act(async () => {
      await result.current.trade({ lpIdx: 0, userIdx: 0, size: 1_000_000n, ...extra }).then((s) => { sig = s as string; }, (e) => { err = e; });
    });
    unmount();
    return { sig, err };
  }
  const sentIxs = (call: number) => (mocks.sendTxWaiting.mock.calls[call][0] as { instructions: TransactionInstruction[] }).instructions;
  const builtAll = () => mocks.built as Built[];

  it("L. (F1) every read made after the click uses the fresh-read Connection, never the shared (batched, cached) one", async () => {
    const { err } = await runOrder();
    expect(err).toBeNull();
    expect(mocks.read.mock.calls.length).toBeGreaterThan(0);
    for (const call of mocks.read.mock.calls) expect(call[0]).toBe(mocks.freshConn);
    const shared = (mocks.useConnectionCompat.mock.results[0].value as { connection: unknown }).connection;
    expect(mocks.freshConn).not.toBe(shared);
  });

  it("A. speculative close: the taker crank is bundled into the first build, the serial planner is not used", async () => {
    mocks.read.mockImplementation(async () => stamp(CLOSING_TERMS));
    const { sig, err } = await runOrder(CLOSE);
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect(mocks.planTakerCrank).not.toHaveBeenCalled();
    expect(mocks.sendTx).not.toHaveBeenCalled(); // no separate crank tx
    const sent = sentIxs(0);
    const trade = builtAll()[0].ixs;
    expect(builtAll()).toHaveLength(1);
    expect(sent.length).toBe(trade.length + 1);
    expect(trade.every((ix) => sent.includes(ix))).toBe(true);
    const crank = sent.filter((ix) => !trade.includes(ix));
    expect(crank).toHaveLength(1);
    expect(crank[0].programId.equals(programId)).toBe(true);
    expect(crank[0].keys.some((k) => k.pubkey.equals(takerPortfolio))).toBe(true);
  });

  it("B. speculative open on v2.1: allocatePrefixForOrder supplies the prefix, planAllocatePrefix is not called (useTrade.ts:913-916)", async () => {
    __setDevnetV21ForTest(true);
    const { err } = await runOrder();
    expect(err).toBeNull();
    expect(mocks.allocatePrefixForOrder).toHaveBeenCalledTimes(1);
    expect(mocks.planAllocatePrefix).not.toHaveBeenCalled();
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    const sent = sentIxs(0);
    expect(sent[0]).toBe(IX_A);
    expect(builtAll()[0].ixs.every((ix) => sent.includes(ix))).toBe(true);
  });

  it("C1a. spec open (no legs) refused before the wallet with a non-curable code: no rebuild, the refusal propagates (specFallback, useTrade.ts:982)", async () => {
    __setDevnetV21ForTest(true);
    script = ["before:7"];
    const { sig, err } = await runOrder();
    expect(sig).toBeNull();
    expect(err).toBeInstanceOf(SimulationRefusal);
    expect((err as { code: number }).code).toBe(7);
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect(mocks.planAllocatePrefix).not.toHaveBeenCalled();
    expect(builtAll()).toHaveLength(1);
  });

  it("C1b. spec open refused Custom 100: the allocate handler resends ONCE without IX_A, no rebuild (useTrade.ts:1079)", async () => {
    __setDevnetV21ForTest(true);
    script = ["before:100", "ok"];
    const { sig, err } = await runOrder();
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(2);
    expect(sentIxs(0)[0]).toBe(IX_A);
    expect(sentIxs(1)).not.toContain(IX_A);
    expect(builtAll()).toHaveLength(1);
    expect(mocks.planAllocatePrefix).not.toHaveBeenCalled();
  });

  it("C2. refused before any wallet with a bundled crank (any code): rebuilt ONCE with planTakerCrank (useTrade.ts:982,991)", async () => {
    mocks.read.mockImplementation(async () => stamp(CLOSING_TERMS));
    script = ["refuse-before", "ok"];
    const { sig, err } = await runOrder(CLOSE);
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(2);
    expect(mocks.planTakerCrank).toHaveBeenCalledTimes(1);
    expect(mocks.walletAsks).toHaveLength(1);
  });

  it("C3a. active legs, not reducing (add), refused 19 before the wallet: rebuilt ONCE with planTakerCrank (useTrade.ts:982-983)", async () => {
    mocks.read.mockImplementation(async () => stamp({ ...TERMS_FRESH, hasActiveLegs: true, takerBeforeQ: 5_000_000n }));
    script = ["before:19", "ok"];
    const { sig, err } = await runOrder({ size: 1_000_000n });
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(2);
    expect(mocks.planTakerCrank).toHaveBeenCalledTimes(1);
    expect(mocks.walletAsks).toHaveLength(1);
  });

  it("C3b. same but refused 121 (EngineLossStale): not a speculative rebuild, the normal loss-stale path handles it (useTrade.ts:1064)", async () => {
    mocks.read.mockImplementation(async () => stamp({ ...TERMS_FRESH, hasActiveLegs: true, takerBeforeQ: 5_000_000n }));
    mocks.planTradeRefresh.mockResolvedValue({ cranks: [], instructions: [] });
    script = ["before:121", "ok"];
    const { err } = await runOrder({ size: 1_000_000n });
    expect(mocks.planTakerCrank).not.toHaveBeenCalled();
    expect(builtAll()).toHaveLength(1); // no second build
    expect(err === null || (err as Error).name !== "SpeculativeRefusedError").toBe(true);
  });

  it("W. shouldWait: never waits out a speculative-fallback refusal, otherwise defers to params.shouldWait (useTrade.ts:1007)", async () => {
    // shouldWait is evaluated when the send starts, before the wallet is reached (walletReached is false then).
    const seen: boolean[] = [];
    const probe = (r: SimulationRefusal) => (mocks.sendTxWaiting.mockImplementation(async (p: { shouldWait: (e: unknown) => boolean; preSignCheck?: () => Promise<void> }) => {
      seen.push(p.shouldWait(r));
      await p.preSignCheck?.();
      return "order-sig";
    }), undefined);
    const wait21 = mkRefusal(21);

    // Spec close (bundled crank): a waitable wrapper 21 is not waited out, params.shouldWait is not consulted.
    mocks.read.mockImplementation(async () => stamp(CLOSING_TERMS));
    const userWait = vi.fn(() => true);
    probe(wait21);
    await runOrder({ ...CLOSE, shouldWait: userWait });
    expect(seen).toEqual([false]);
    expect(userWait).not.toHaveBeenCalled();

    // Spec open without legs: defers to params.shouldWait.
    seen.length = 0;
    mocks.read.mockImplementation(async () => stamp(TERMS_FRESH));
    const openWait = vi.fn(() => true);
    probe(wait21);
    await runOrder({ shouldWait: openWait });
    expect(seen).toEqual([true]);
    expect(openWait).toHaveBeenCalledWith(wait21);

    // Spec open, no params.shouldWait: true.
    seen.length = 0;
    probe(wait21);
    await runOrder();
    expect(seen).toEqual([true]);
  });

  it("D. refused AFTER the wallet was reached: no rebuild, the refusal propagates, serial planners never run", async () => {
    __setDevnetV21ForTest(true);
    script = ["refuse-after"];
    const { sig, err } = await runOrder();
    expect(sig).toBeNull();
    expect(err).toBeInstanceOf(SimulationRefusal);
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect(mocks.planAllocatePrefix).not.toHaveBeenCalled();
    expect(mocks.planTakerCrank).not.toHaveBeenCalled();
    expect(builtAll()).toHaveLength(1);
  });

  it("D2. bundled close crank refused AFTER the wallet was reached (also with active legs and a curable 19): never rebuilt, never signed twice", async () => {
    mocks.read.mockImplementation(async () => stamp(CLOSING_TERMS));
    script = ["refuse-after", "ok"];
    const { sig, err } = await runOrder(CLOSE);
    expect(sig).toBeNull();
    expect(err).toBeInstanceOf(SimulationRefusal);
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect(mocks.planTakerCrank).not.toHaveBeenCalled();
    expect(builtAll()).toHaveLength(1);
    // A refusal arriving after the wallet must also not be "surfaced at once for a rebuild": shouldWait defers to the caller.
    const sw = (mocks.sendTxWaiting.mock.calls[0][0] as { shouldWait: (e: unknown) => boolean }).shouldWait;
    expect(sw(mkRefusal(19))).toBe(true);
  });

  it("E1. NEXT_PUBLIC_TRADE_ONE_SIM=0: the first build uses planAllocatePrefix, not allocatePrefixForOrder (useTrade.ts:916-919)", async () => {
    process.env.NEXT_PUBLIC_TRADE_ONE_SIM = "0";
    __setDevnetV21ForTest(true);
    const { err } = await runOrder();
    expect(err).toBeNull();
    expect(mocks.planAllocatePrefix).toHaveBeenCalledTimes(1);
    expect(mocks.allocatePrefixForOrder).not.toHaveBeenCalled();
    expect(sentIxs(0)[0]).toBe(IX_B);
  });

  it("E2. NEXT_PUBLIC_TRADE_ONE_SIM=0: the first build uses planTakerCrank", async () => {
    process.env.NEXT_PUBLIC_TRADE_ONE_SIM = "0";
    mocks.read.mockImplementation(async () => stamp(CLOSING_TERMS));
    const { err } = await runOrder(CLOSE);
    expect(err).toBeNull();
    expect(mocks.planTakerCrank).toHaveBeenCalledTimes(1);
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
  });

  it("E3. NEXT_PUBLIC_TRADE_FAST_PATH=0: serial reads, the snapshot is never read or taken", async () => {
    process.env.NEXT_PUBLIC_TRADE_FAST_PATH = "0";
    const { err } = await runOrder();
    expect(err).toBeNull();
    expect(mocks.read).not.toHaveBeenCalled();
    expect(mocks.take).not.toHaveBeenCalled();
    expect(mocks.fetchTradeFeeBps).toHaveBeenCalled(); // the serial fee read
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect((mocks.sendTxWaiting.mock.calls[0][0] as { preSignCheck?: unknown }).preSignCheck).toBeUndefined();
  });

  it("F. prefetch with differing terms + gate refusal before the wallet: refusal not shown, rebuilt from the fresh read", async () => {
    const stale = { ...TERMS_FRESH, takerId: { ...TERMS_FRESH.takerId, matcherSequence: 1n } };
    mocks.take.mockResolvedValue(stamp(stale));
    script = ["refuse-before", "ok"];
    const { sig, err } = await runOrder();
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(2);
    expect(mocks.take).toHaveBeenCalledTimes(1); // the rebuild (usePrefetch=false) does not consult the prefetch
    expect(builtAll()).toHaveLength(2);
    expect(builtAll()[0].params.takerId).toEqual(stale.takerId);
    expect(builtAll()[1].params.takerId).toEqual(TERMS_FRESH.takerId);
    expect(mocks.walletAsks).toHaveLength(1);
    expect(builtAll()[1].ixs.every((ix) => mocks.walletAsks[0].includes(ix))).toBe(true);
  });

  it("G. self-heal market bytes are the FRESH post-click bytes and slot, never the prefetched ones", async () => {
    mocks.take.mockResolvedValue(stamp(TERMS_FRESH, { slot: 125n, market: new Uint8Array(32).fill(0x11) }));
    mocks.read.mockImplementation(async () => stamp(TERMS_FRESH, { slot: 500n, market: new Uint8Array(32).fill(0xaa) }));
    const { err } = await runOrder();
    expect(err).toBeNull();
    expect(builtAll()).toHaveLength(1); // equal terms: the prefetch built the order, no rebuild
    const heal = (mocks.sendTxWaiting.mock.calls[0][0] as { selfHeal?: { marketBytes?: () => { data: Uint8Array; slot: bigint } | null } }).selfHeal;
    const got = heal!.marketBytes!();
    expect(got!.data[0]).toBe(0xaa);
    expect(got!.data.every((b) => b === 0xaa)).toBe(true);
    expect(got!.slot >= 500n).toBe(true);
  });

  it("H. multi-tx leg path never uses the prefetch: terms come from the post-click read", async () => {
    const stale = { ...TERMS_FRESH, takerId: { ...TERMS_FRESH.takerId, portfolioId: 777n } };
    mocks.take.mockResolvedValue(stamp(stale));
    mocks.sendLegGroups.mockImplementation(async (a: { legs: bigint[]; buildGroupIxs: (g: bigint[], i: number) => unknown[] }) => {
      a.buildGroupIxs(a.legs, 0);
      return { signatures: ["leg-sig"] };
    });
    const { sig, err } = await runOrder({ sizes: [400_000n, 300_000n, 300_000n] });
    expect(err).toBeNull();
    expect(sig).toBe("leg-sig");
    expect(mocks.sendLegGroups).toHaveBeenCalledTimes(1);
    expect(mocks.take).not.toHaveBeenCalled();
    expect(mocks.read).toHaveBeenCalledTimes(1);
    expect(builtAll().length).toBeGreaterThan(0);
    for (const b of builtAll()) expect(b.params.takerId).toEqual(TERMS_FRESH.takerId);
    expect(mocks.sendTxWaiting).not.toHaveBeenCalled();
  });

  it("I. a prefetch that never settles does not delay the order", async () => {
    mocks.take.mockReturnValue(new Promise(() => {}));
    const { sig, err } = await runOrder();
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(mocks.take).toHaveBeenCalledTimes(1);
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect(builtAll()).toHaveLength(1);
    expect(builtAll()[0].params.takerId).toEqual(TERMS_FRESH.takerId);
  });

  it("J. a prefetch older than beforeTradeMinSlot is discarded: fresh terms on the FIRST build, no stale rebuild", async () => {
    mocks.minSlot.mockReturnValue(200);
    const stale = { ...TERMS_FRESH, feeBps: 120n };
    mocks.take.mockResolvedValue(stamp(stale, { slot: 150n }));
    mocks.read.mockImplementation(async () => stamp(TERMS_FRESH, { slot: 300n }));
    const { err } = await runOrder();
    expect(err).toBeNull();
    expect(builtAll()).toHaveLength(1);
    expect(builtAll()[0].params.feeBps).toBe(TERMS_FRESH.feeBps);
    expect(mocks.sendTxWaiting).toHaveBeenCalledTimes(1);
    expect((mocks.read.mock.calls[0][2] as { minContextSlot?: number }).minContextSlot).toBe(200);
  });

  it("K. a verify read at an earlier slot than the prefetch is stale: rebuilt, nothing signed on the first build", async () => {
    mocks.take.mockResolvedValue(stamp(TERMS_FRESH, { slot: 100n }));
    mocks.read.mockImplementation(async () => stamp(TERMS_FRESH, { slot: 90n }));
    const { sig, err } = await runOrder();
    expect(err).toBeNull();
    expect(sig).toBe("order-sig");
    expect(builtAll()).toHaveLength(2);
    expect(mocks.walletAsks).toHaveLength(1);
    expect(builtAll()[0].ixs.some((ix) => mocks.walletAsks[0].includes(ix))).toBe(false);
    expect(builtAll()[1].ixs.every((ix) => mocks.walletAsks[0].includes(ix))).toBe(true);
    expect(mocks.take).toHaveBeenCalledTimes(1);
  });
});
