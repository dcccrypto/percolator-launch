/**
 * J10 hook level: the v2.2 fast path (one batched snapshot) and its safety contract.
 *  1. A prefetched snapshot (the confirm screen) may only BUILD the order. If any term differs from a read started after the click, the wallet is
 *     never asked to sign the prefetched values; the order is rebuilt once from the fresh read.
 *  2. That check runs before the separate maintenance-crank tx too.
 *  3. The busy-side guard on the fast path: a risen rate refuses, an unreadable snapshot (twice) refuses, a snapshot older than FRESH_FOR_SIGN_MS
 *     at hand-off is read again.
 *  4. A failed fresh read with a busyGuard is BusyFeeUnreadableError, nothing signed.
 * Harness from useTrade.busy-before-crank.test.ts. Only the snapshot read / take / derive functions are replaced (derive reads the terms the test
 * stamped on the snapshot); the real signedTermsKey, PrefetchStaleError, runOrder rebuild loop and assertBusyFeeNotRisen run. The mocked
 * sendTxWaiting is the wallet: it runs the preSignCheck it was handed (exactly where lib/tx.ts sendTx runs it) and then records a "wallet ask".
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey, type TransactionInstruction } from "@solana/web3.js";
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
  built: [] as unknown[],
  walletAsks: [] as unknown[][],
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: mocks.useConnectionCompat, useWalletCompat: mocks.useWalletCompat }));
vi.mock("@/components/providers/SlabProvider", () => ({ useSlabState: mocks.useSlabState }));
vi.mock("@/lib/tx", () => ({
  sendTx: mocks.sendTx,
  sendTxWaiting: mocks.sendTxWaiting,
  prewarmTxLanding: vi.fn(),
  simulateForGate: mocks.simulateForGate,
  SimulationRefusal: class SimulationRefusal extends Error {},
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

import { useTrade } from "@/hooks/useTrade";
import { BusyFeeRoseError, BusyFeeUnreadableError } from "@/lib/v22/fresh-busy-fee";
import { FRESH_FOR_SIGN_MS, SnapshotReadError } from "@/lib/v22/trade-snapshot";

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
// A prefetched value set that differs from TERMS_FRESH in exactly one term (and every one of them differs in the tx signed).
const STALE: Array<[string, (t: TradeTerms) => TradeTerms]> = [
  ["taker portfolioId", (t) => ({ ...t, takerId: { ...t.takerId, portfolioId: 777n } })],
  ["taker matcherSequence", (t) => ({ ...t, takerId: { ...t.takerId, matcherSequence: 4n } })],
  ["taker positionEpoch", (t) => ({ ...t, takerId: { ...t.takerId, positionEpoch: 0n } })],
  ["LP identity", (t) => ({ ...t, lpId: { ...t.lpId, matcherSequence: 1n } })],
  ["fee bps", (t) => ({ ...t, feeBps: 120n })],
  ["marketId", (t) => ({ ...t, marketId: 2n })],
  ["levGuard", (t) => ({ ...t, levGuard: false })],
  ["taker position", (t) => ({ ...t, takerBeforeQ: 5_000_000n })],
];
const stamp = (terms: TradeTerms, o: { busy?: bigint | null; at?: number } = {}): Stamped => ({
  keys: {} as never, slot: 100n, startedAt: Date.now(), at: o.at ?? Date.now(), market: market(0), taker: null, lp: null, matcherCtx: null, guard: null, busyLp: null,
  __terms: terms, __busy: o.busy === undefined ? 50n : o.busy,
});

describe("useTrade fast path: prefetch verification and the busy-side guard", () => {
  let slabAddress = "";
  let seq = 150;
  beforeEach(() => {
    vi.clearAllMocks();
    for (const m of [mocks.sendTx, mocks.sendTxWaiting, mocks.fetchTradeFeeBps, mocks.planTakerCrank, mocks.fresh, mocks.read, mocks.take, mocks.busyLp]) m.mockReset();
    mocks.built.length = 0;
    mocks.walletAsks.length = 0;
    // The wallet: the pre-sign check first (as sendTx does), then the ask.
    mocks.sendTxWaiting.mockImplementation(async (p: { preSignCheck?: () => Promise<void>; instructions: unknown[] }) => {
      await p.preSignCheck?.();
      mocks.walletAsks.push(p.instructions);
      return "order-sig";
    });
    mocks.sendTx.mockResolvedValue("crank-sig");
    mocks.fresh.mockResolvedValue(99n); // the serial busy reader (used when no busy LP is known)
    mocks.fetchTradeFeeBps.mockResolvedValue(135n);
    mocks.planTakerCrank.mockResolvedValue("separate-tx");
    mocks.take.mockResolvedValue(null);
    mocks.busyLp.mockResolvedValue(undefined); // no busy LP unless a test needs the snapshot-based guard
    slabAddress = new PublicKey(new Uint8Array(32).fill(seq++)).toBase58();
    __resetLotRegistryForTest();
    mocks.isV17Account.mockReturnValue(true);
    mocks.parsePortfolioV17.mockReturnValue({ owner: walletPk, legs: [{ active: true }] });
    mocks.deriveMatcherDelegate.mockReturnValue([new PublicKey(new Uint8Array(32).fill(17)), 254]);
    mocks.getLivePriceSnapshot.mockReturnValue({ priceUsd: 1, priceE6: 1_000_000n, price: 1, change24h: null, high24h: null, low24h: null, loading: false });
    mocks.simulateForGate.mockResolvedValue({ err: null, rpcFailed: false, logs: [], unitsConsumed: 300_000 });
    mocks.useConnectionCompat.mockReturnValue({ connection: { getProgramAccounts: vi.fn().mockResolvedValue([{ pubkey: takerPortfolio, account: { data: Buffer.from([1]) } }]), getAccountInfo: vi.fn().mockResolvedValue({ data: Buffer.alloc(64), owner: programId }) } });
    mocks.useWalletCompat.mockReturnValue({ publicKey: walletPk, connected: true });
    mocks.useSlabState.mockReturnValue({
      config: { oracleAuthority: PublicKey.default, indexFeedId: PublicKey.default, authorityPriceE6: 1_000_000n },
      accounts: [], raw: Buffer.from(market(0)), programId, wrapperConfigV17: { oracleMode: 0, tradeFeeBps: 30n }, refresh: vi.fn(), slabAddress,
    });
    __setDevnetV21ForTest(false);
    __setDevnetV22ForTest(true);
  });
  afterEach(() => { __setDevnetV21ForTest(null); __setDevnetV22ForTest(null); });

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
  /** What the wallet was asked to sign: the TradeCpi params of the batch whose instructions it received. */
  const signedParams = (i: number): Built["params"] | undefined => {
    const asked = mocks.walletAsks[i] as unknown[];
    return (mocks.built as Built[]).find((b) => b.ixs.some((ix) => asked.includes(ix)))?.params;
  };
  const freshAlways = (t: TradeTerms = TERMS_FRESH, o: { busy?: bigint | null; at?: number } = {}) => mocks.read.mockImplementation(async () => stamp(t, o));
  const prefetched = (t: TradeTerms, o: { busy?: bigint | null; at?: number } = {}) => mocks.take.mockResolvedValue(stamp(t, o));

  describe("1. a stale prefetch is never signed", () => {
    // Mutation killed: verifyPrefetch no longer throws PrefetchStaleError on a differing key (`if (!same) throw` removed / inverted),
    // or fastPreSign stops calling verifyPrefetch. Then the wallet is asked for the PREFETCHED terms.
    it.each(STALE)("prefetched %s differs from the fresh read: refused before the wallet, rebuilt ONCE from the fresh read, signed values are the fresh ones", async (_n, mutate) => {
      const staleTerms = mutate(TERMS_FRESH);
      freshAlways();
      prefetched(staleTerms);
      const { sig, err } = await runOrder();
      expect(err).toBeNull();
      expect(sig).toBe("order-sig");
      expect(mocks.walletAsks).toHaveLength(1);
      expect(signedParams(0)).toEqual({ takerId: TERMS_FRESH.takerId, lpId: TERMS_FRESH.lpId, marketId: TERMS_FRESH.marketId, feeBps: TERMS_FRESH.feeBps, levGuard: TERMS_FRESH.levGuard });
      // exactly one rebuild: the prefetched build + the fresh build; the prefetched one was never handed to the wallet
      const built = mocks.built as Built[];
      expect(built).toHaveLength(2);
      expect(built[0].params.takerId).toEqual(staleTerms.takerId);
      expect(built[1].params).toEqual(signedParams(0));
      expect(mocks.walletAsks.some((asked) => built[0].ixs.some((ix) => asked.includes(ix)) && !built[1].ixs.some((ix) => asked.includes(ix)))).toBe(false);
      expect(mocks.take).toHaveBeenCalledTimes(1); // the rebuild does not take a prefetch again
      expect(mocks.read).toHaveBeenCalledTimes(2); // the click's read + the rebuild's own read
    });
    it("equal snapshots (separate objects, same terms): no rebuild, the wallet is asked once, nothing re-read", async () => {
      freshAlways();
      prefetched({ ...TERMS_FRESH, takerId: { ...TERMS_FRESH.takerId } });
      const { err } = await runOrder();
      expect(err).toBeNull();
      expect(mocks.walletAsks).toHaveLength(1);
      expect(mocks.built).toHaveLength(1);
      expect(mocks.read).toHaveBeenCalledTimes(1);
      expect(signedParams(0)).toMatchObject({ feeBps: 135n, levGuard: true });
    });
    it("no prefetch (null): built from the fresh read, no rebuild", async () => {
      freshAlways();
      const { err } = await runOrder();
      expect(err).toBeNull();
      expect(mocks.built).toHaveLength(1);
      expect(mocks.walletAsks).toHaveLength(1);
    });
    it("a prefetch that is stale on EVERY attempt cannot loop: the rebuild does not use a prefetch, so at most one rebuild", async () => {
      freshAlways();
      mocks.take.mockImplementation(async () => stamp({ ...TERMS_FRESH, feeBps: 1n }));
      await runOrder();
      expect(mocks.take).toHaveBeenCalledTimes(1);
      expect(mocks.built).toHaveLength(2);
    });
    it("the self-heal gets the market bytes of THIS order's snapshot once (then the market is read as before)", async () => {
      freshAlways();
      await runOrder();
      const heal = (mocks.sendTxWaiting.mock.calls[0][0] as { selfHeal?: { marketBytes?: () => { data: Uint8Array; slot: bigint } | null } }).selfHeal;
      const first = heal!.marketBytes!();
      expect(first?.data).toHaveLength(market(0).length);
      expect(first!.slot >= 100n).toBe(true);
      expect(heal!.marketBytes!()).toBeNull();
    });
  });

  describe("2. verification happens before the separate maintenance-crank tx", () => {
  // J10 r2: these tests pin the SERIAL taker-crank planner (planTakerCrank + a separate crank tx). The one-simulation first build
  // reaches the same planner only after its list is refused; that path is pinned in useTrade.one-sim.test.ts.
  beforeEach(() => { process.env.NEXT_PUBLIC_TRADE_ONE_SIM = "0"; });
  afterEach(() => { delete process.env.NEXT_PUBLIC_TRADE_ONE_SIM; });
    // Mutation killed: removing `await verifyPrefetch()` from the hasActiveLegs branch. Then a crank built on prefetched bytes is signed.
    it("prefetch says active legs, the fresh read says none: no crank is planned or signed (the rebuilt order has no crank)", async () => {
      freshAlways({ ...TERMS_FRESH, hasActiveLegs: false });
      prefetched({ ...TERMS_FRESH, hasActiveLegs: true });
      const { err } = await runOrder({ confirmedFeeCap: true, busyGuard: GUARD });
      expect(err).toBeNull();
      expect(mocks.planTakerCrank).not.toHaveBeenCalled();
      expect(mocks.sendTx).not.toHaveBeenCalled();
      expect(mocks.walletAsks).toHaveLength(1);
    });
    it("both say active legs but another term is stale: the crank is planned and signed ONCE, only after the fresh read matched (on the rebuild)", async () => {
      freshAlways({ ...TERMS_FRESH, hasActiveLegs: true });
      prefetched({ ...TERMS_FRESH, hasActiveLegs: true, takerId: { ...TERMS_FRESH.takerId, matcherSequence: 1n } });
      const { err } = await runOrder();
      expect(err).toBeNull();
      expect(mocks.planTakerCrank).toHaveBeenCalledTimes(1);
      expect(mocks.sendTx).toHaveBeenCalledTimes(1);
      expect(mocks.walletAsks).toHaveLength(1);
      expect(signedParams(0)?.takerId).toEqual(TERMS_FRESH.takerId);
    });
    it("a matching prefetch with active legs: one crank, one order, no rebuild", async () => {
      freshAlways({ ...TERMS_FRESH, hasActiveLegs: true });
      prefetched({ ...TERMS_FRESH, hasActiveLegs: true });
      const { err } = await runOrder();
      expect(err).toBeNull();
      expect(mocks.sendTx).toHaveBeenCalledTimes(1);
      expect(mocks.built).toHaveLength(1);
    });
  });

  describe("3. the busy-side guard on the fast path", () => {
    beforeEach(() => { mocks.busyLp.mockResolvedValue(LP_BUSY); });
    const run = () => runOrder({ confirmedFeeCap: true, busyGuard: GUARD });

    it("rate above confirmed (snapshot says 500 bps vs 99 confirmed): BusyFeeRoseError, the wallet is never asked", async () => {
      freshAlways(TERMS_FRESH, { busy: 500n });
      const { sig, err } = await run();
      expect(sig).toBeNull();
      expect(err).toBeInstanceOf(BusyFeeRoseError);
      expect(mocks.walletAsks).toHaveLength(0);
      expect(mocks.sendTx).not.toHaveBeenCalled();
    });
    it("equal or lower rate: signed, from the snapshot (the serial reader is not used)", async () => {
      freshAlways(TERMS_FRESH, { busy: 99n });
      const { err } = await run();
      expect(err).toBeNull();
      expect(mocks.walletAsks).toHaveLength(1);
      expect(mocks.fresh).not.toHaveBeenCalled();
    });
    // Mutation killed: the retry or the fail-closed throw in the busy check (null treated as 0 / as "fine").
    it("snapshot rate unreadable twice (null, then a re-read that is null again): BusyFeeUnreadableError, nothing signed", async () => {
      freshAlways(TERMS_FRESH, { busy: null });
      const { err } = await run();
      expect(err).toBeInstanceOf(BusyFeeUnreadableError);
      expect(mocks.walletAsks).toHaveLength(0);
      expect(mocks.sendTx).not.toHaveBeenCalled();
      expect(mocks.read).toHaveBeenCalledTimes(2); // the click's read + one new read for the retry
    });
    it("unreadable once, readable on the retry's new read: proceeds", async () => {
      let n = 0;
      mocks.read.mockImplementation(async () => stamp(TERMS_FRESH, { busy: n++ === 0 ? null : 50n }));
      const { err } = await run();
      expect(err).toBeNull();
      expect(mocks.walletAsks).toHaveLength(1);
    });
    // Mutation killed (verified locally): `Date.now() - s.at > FRESH_FOR_SIGN_MS` made always false in fastPreSign. Then the 5 s-old
    // snapshot (500 bps) is used instead of a new read (50 bps) and the order is wrongly refused.
    it("snapshot finished more than FRESH_FOR_SIGN_MS before hand-off: a NEW read is made and its rate is the one used", async () => {
      let n = 0;
      mocks.read.mockImplementation(async () => (n++ === 0 ? stamp(TERMS_FRESH, { busy: 500n, at: Date.now() - (FRESH_FOR_SIGN_MS + 3_000) }) : stamp(TERMS_FRESH, { busy: 50n })));
      const { err } = await run();
      expect(err).toBeNull();
      expect(mocks.read).toHaveBeenCalledTimes(2);
      expect(mocks.walletAsks).toHaveLength(1);
    });
    it("the new read can refuse too (old snapshot looked fine, the re-read shows a rise)", async () => {
      let n = 0;
      mocks.read.mockImplementation(async () => (n++ === 0 ? stamp(TERMS_FRESH, { busy: 10n, at: Date.now() - 10_000 }) : stamp(TERMS_FRESH, { busy: 900n })));
      const { err } = await run();
      expect(err).toBeInstanceOf(BusyFeeRoseError);
      expect(mocks.walletAsks).toHaveLength(0);
    });
    it("a snapshot finished within FRESH_FOR_SIGN_MS is used as is: no extra read", async () => {
      freshAlways(TERMS_FRESH, { busy: 50n, at: Date.now() - (FRESH_FOR_SIGN_MS - 1_000) });
      const { err } = await run();
      expect(err).toBeNull();
      expect(mocks.read).toHaveBeenCalledTimes(1);
    });
    it("a prefetched order: the fresh (post-click) snapshot supplies the rate, not the prefetched one", async () => {
      freshAlways(TERMS_FRESH, { busy: 500n });
      prefetched(TERMS_FRESH, { busy: 10n });
      const { err } = await run();
      expect(err).toBeInstanceOf(BusyFeeRoseError);
      expect(mocks.walletAsks).toHaveLength(0);
    });
    it("a risen busy-side fee also refuses before the separate maintenance crank is signed (serial guard, unchanged)", async () => {
      mocks.busyLp.mockResolvedValue(undefined);
      mocks.fresh.mockResolvedValue(500n);
      freshAlways({ ...TERMS_FRESH, hasActiveLegs: true });
      const { err } = await run();
      expect(err).toBeInstanceOf(BusyFeeRoseError);
      expect(mocks.sendTx).not.toHaveBeenCalled();
      expect(mocks.walletAsks).toHaveLength(0);
    });
  });

  describe("4. fast-path fresh read failure", () => {
    // Mutation killed: dropping the BusyFeeUnreadableError mapping around `await freshP` (the raw SnapshotReadError would surface),
    // or building on prefetched values without the fresh read (verifyPrefetch swallowing the failure).
    it("fresh read fails, busyGuard present: BusyFeeUnreadableError, nothing signed (no prefetch)", async () => {
      mocks.read.mockImplementation(() => Promise.reject(new SnapshotReadError(new Error("rpc down"))));
      const { sig, err } = await runOrder({ confirmedFeeCap: true, busyGuard: GUARD });
      expect(sig).toBeNull();
      expect(err).toBeInstanceOf(BusyFeeUnreadableError);
      expect(mocks.walletAsks).toHaveLength(0);
      expect(mocks.sendTx).not.toHaveBeenCalled();
      expect(mocks.sendTxWaiting).not.toHaveBeenCalled();
    });
    it("fresh read fails but a prefetch exists: the order is built, the pre-sign check still refuses (BusyFeeUnreadableError), the wallet is never asked", async () => {
      mocks.read.mockImplementation(() => Promise.reject(new SnapshotReadError(new Error("rpc down"))));
      prefetched(TERMS_FRESH);
      const { err } = await runOrder({ confirmedFeeCap: true, busyGuard: GUARD });
      expect(err).toBeInstanceOf(BusyFeeUnreadableError);
      expect(mocks.walletAsks).toHaveLength(0);
      expect(mocks.sendTx).not.toHaveBeenCalled();
    });
    it("same with active legs: the crank is not signed either", async () => {
      mocks.read.mockImplementation(() => Promise.reject(new SnapshotReadError(new Error("rpc down"))));
      prefetched({ ...TERMS_FRESH, hasActiveLegs: true });
      const { err } = await runOrder({ confirmedFeeCap: true, busyGuard: GUARD });
      expect(err).toBeInstanceOf(BusyFeeUnreadableError);
      expect(mocks.sendTx).not.toHaveBeenCalled();
      expect(mocks.walletAsks).toHaveLength(0);
    });
    it("no busyGuard (no confirm screen): the plain read failure surfaces, still nothing signed", async () => {
      mocks.read.mockImplementation(() => Promise.reject(new SnapshotReadError(new Error("rpc down"))));
      const { err } = await runOrder();
      expect(err).toBeInstanceOf(SnapshotReadError);
      expect(err).not.toBeInstanceOf(BusyFeeUnreadableError);
      expect(mocks.walletAsks).toHaveLength(0);
    });
  });
});
