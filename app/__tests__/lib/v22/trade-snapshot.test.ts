// @vitest-environment node
/**
 * J10 lib/v22/trade-snapshot.ts: one batched read, the retry, the prefetch handoff, and the pure derivations equal the serial readers
 * they replaced (on the same bytes). Each describe names the mutation it kills.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { LAYOUT_V22 } from "@/lib/v22/sdk";
import { pinV22, v22MarketBytes, v22Portfolio, v22PortfolioBase, V22_PROGRAM, V22_SLAB } from "../../helpers/v22-fixtures";
import * as C from "@/lib/limits/constants";
import {
  FRESH_FOR_SIGN_MS, PREFETCH_MAX_AGE_MS, SnapshotReadError, __resetTradeSnapshotPrefetch, deriveTradeTerms, prefetchTradeSnapshot,
  readTradeSnapshot, signedTermsKey, takePrefetchedSnapshot, type TradeSnapshot, type TradeSnapshotKeys, type TradeTerms,
} from "@/lib/v22/trade-snapshot";
import { levGuardPda, levGuardExists, resetLevGuardCache } from "@/lib/v22/lev-guard";
import { readAssetMarketId, readPortfolioIdentity } from "@/lib/v18-wire";
import { fetchTradeFeeBps } from "@/lib/limits/trade-fee-resolve";
import { BusyFeeUnreadableError } from "@/lib/v22/busy-fee-unreadable";
import { parsePortfolio } from "@/lib/v22/layout";
import { readEffectivePosition } from "@/lib/position-change";
import { signedPositionForAsset, decodeMarketEngineView } from "@/lib/limits/decode";

pinV22();

const pk = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
const KEYS: TradeSnapshotKeys = { programId: V22_PROGRAM, market: V22_SLAB, taker: pk(31), lp: pk(32), matcherCtx: pk(33), busyLp: null };
const GUARD_PK = levGuardPda(V22_PROGRAM, V22_SLAB);

const info = (data: Uint8Array | Buffer, owner: PublicKey = V22_PROGRAM) => ({ data: Buffer.from(data), owner, executable: false, lamports: 1 });
const MARKET = v22MarketBytes();
const TAKER = v22Portfolio({ side: 0, basis: 5_000_000n, active: true });
const LP = v22Portfolio({ side: 1, basis: 5_000_000n, active: true });
const CTX = new Uint8Array(512).fill(1);

type Resp = { context: { slot: number }; value: Array<ReturnType<typeof info> | null> };
function conn(fn: (list: PublicKey[], o: unknown) => Promise<Resp>) {
  return { getMultipleAccountsInfoAndContext: vi.fn(fn) };
}
const okResp = (value: Resp["value"], slot = 777): Resp => ({ context: { slot }, value });

describe("readTradeSnapshot: ONE RPC call for everything", () => {
  // Kills: reading market / taker / LP / ctx / guard with separate calls (calls !== 1), or dropping any of them from the list.
  it("one getMultipleAccountsInfoAndContext with [market, taker, lp, ctx, guard] at confirmed, minContextSlot forwarded", async () => {
    const c = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), info(CTX), info(new Uint8Array(8))]));
    const s = await readTradeSnapshot(c, KEYS, { withGuard: true, minContextSlot: 123 });
    expect(c.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(1);
    const [list, o] = c.getMultipleAccountsInfoAndContext.mock.calls[0] as unknown as [PublicKey[], Record<string, unknown>];
    expect(list.map((k) => k.toBase58())).toEqual([KEYS.market, KEYS.taker, KEYS.lp, KEYS.matcherCtx, GUARD_PK].map((k) => k.toBase58()));
    expect(o).toEqual({ commitment: "confirmed", minContextSlot: 123 });
    expect(s.slot).toBe(777n);
    expect(Buffer.from(s.market).equals(Buffer.from(MARKET))).toBe(true);
    expect(Buffer.from(s.taker!).equals(TAKER)).toBe(true);
    expect(Buffer.from(s.lp!).equals(LP)).toBe(true);
    expect(s.matcherCtx).toEqual(CTX);
    expect(s.guard).not.toBeNull();
    expect(s.guard).not.toBeUndefined();
    // the blockhash is never part of a snapshot
    expect(Object.keys(s).some((k) => /blockhash/i.test(k))).toBe(false);
  });
  it("no minContextSlot -> none sent", async () => {
    const c = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), null, null]));
    await readTradeSnapshot(c, KEYS, { withGuard: true });
    expect(c.getMultipleAccountsInfoAndContext.mock.calls[0][1]).toEqual({ commitment: "confirmed" });
  });
  // Kills: conflating "guard absent" (null) with "guard not read" (undefined): busyFeeFromSnapshot passes undefined on as "flag off".
  it("guard: read and absent = null; not read (withGuard false) = undefined, and its address is not requested", async () => {
    const a = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), null, null]));
    const sa = await readTradeSnapshot(a, KEYS, { withGuard: true });
    expect(sa.guard).toBeNull();
    expect(sa.matcherCtx).toBeNull();
    const b = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), info(CTX)]));
    const sb = await readTradeSnapshot(b, KEYS, { withGuard: false });
    expect(sb.guard).toBeUndefined();
    expect((b.getMultipleAccountsInfoAndContext.mock.calls[0][0] as PublicKey[]).length).toBe(4);
  });
  it("a distinct busy LP rides in the SAME call (index follows the guard); same as lp = no extra key", async () => {
    const BUSY = new Uint8Array(LP).fill(7, 100, 140);
    const c = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), info(CTX), null, info(BUSY)]));
    const s = await readTradeSnapshot(c, { ...KEYS, busyLp: pk(40) }, { withGuard: true });
    expect(c.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(1);
    expect((c.getMultipleAccountsInfoAndContext.mock.calls[0][0] as PublicKey[])[5].equals(pk(40))).toBe(true);
    expect(Buffer.from(s.busyLp!).equals(Buffer.from(BUSY))).toBe(true);
    const c2 = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), info(CTX), info(BUSY)]));
    const s2 = await readTradeSnapshot(c2, { ...KEYS, busyLp: pk(40) }, { withGuard: false });
    expect(Buffer.from(s2.busyLp!).equals(Buffer.from(BUSY))).toBe(true);
    const c3 = conn(async () => okResp([info(MARKET), info(TAKER), info(LP), info(CTX), null]));
    const s3 = await readTradeSnapshot(c3, { ...KEYS, busyLp: KEYS.lp }, { withGuard: true });
    expect((c3.getMultipleAccountsInfoAndContext.mock.calls[0][0] as PublicKey[]).length).toBe(5);
    expect(Buffer.from(s3.busyLp!).equals(LP)).toBe(true);
  });
});

describe("readTradeSnapshot: retry once, then SnapshotReadError", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  // Kills: no retry (1 call), retrying more than once (3 calls), swallowing the failure.
  it("fails once then succeeds: 2 calls", async () => {
    let n = 0;
    const c = conn(async () => { if (n++ === 0) throw new Error("429"); return okResp([info(MARKET), info(TAKER), info(LP), null, null]); });
    const p = readTradeSnapshot(c, KEYS, { withGuard: true });
    await vi.advanceTimersByTimeAsync(1_000);
    expect((await p).slot).toBe(777n);
    expect(c.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(2);
  });
  it("fails twice: SnapshotReadError after exactly 2 calls, cause kept", async () => {
    const c = conn(async () => { throw new Error("rpc down"); });
    const p = readTradeSnapshot(c, KEYS, { withGuard: true }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    const e = await p;
    expect(e).toBeInstanceOf(SnapshotReadError);
    expect(((e as Error).cause as Error).message).toBe("rpc down");
    expect(c.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(2);
  });
  it("a missing market account counts as a failed read (retried once, then SnapshotReadError)", async () => {
    const c = conn(async () => okResp([null, info(TAKER), info(LP), null, null]));
    const p = readTradeSnapshot(c, KEYS, { withGuard: true }).catch((e) => e);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toBeInstanceOf(SnapshotReadError);
    expect(c.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(2);
  });
  it("a hung read times out (4 s) and is retried once", async () => {
    let n = 0;
    const c = conn(() => (n++ === 0 ? new Promise<Resp>(() => {}) : Promise.resolve(okResp([info(MARKET), info(TAKER), info(LP), null, null]))));
    const p = readTradeSnapshot(c, KEYS, { withGuard: true });
    await vi.advanceTimersByTimeAsync(10_000);
    await p;
    expect(c.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(2);
  });
});

describe("prefetch: takePrefetchedSnapshot", () => {
  const T0 = 1_700_000_000_000;
  const good = () => conn(async () => okResp([info(MARKET), info(TAKER), info(LP), info(CTX), null]));
  beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); __resetTradeSnapshotPrefetch(); });
  afterEach(() => { __resetTradeSnapshotPrefetch(); vi.useRealTimers(); });

  it("constants: prefetch 15 s, fresh-for-sign 2 s", () => {
    expect(PREFETCH_MAX_AGE_MS).toBe(15_000);
    expect(FRESH_FOR_SIGN_MS).toBe(2_000);
  });
  // Kills: dropping the key comparison (a snapshot of another order / market / taker used to build this one).
  it("same keys: the snapshot; any other key: null", async () => {
    for (const other of [
      { ...KEYS, taker: pk(50) }, { ...KEYS, lp: pk(50) }, { ...KEYS, market: pk(50) }, { ...KEYS, matcherCtx: pk(50) },
      { ...KEYS, programId: pk(50) }, { ...KEYS, busyLp: pk(50) },
    ]) {
      prefetchTradeSnapshot(good(), KEYS, { withGuard: true });
      expect(await takePrefetchedSnapshot(other)).toBeNull();
    }
    prefetchTradeSnapshot(good(), KEYS, { withGuard: true });
    expect((await takePrefetchedSnapshot({ ...KEYS }))?.slot).toBe(777n);
  });
  // Kills: not clearing the slot on take (one prefetch feeding two orders).
  it("consumed once: a second take is null", async () => {
    prefetchTradeSnapshot(good(), KEYS, { withGuard: true });
    expect(await takePrefetchedSnapshot(KEYS)).not.toBeNull();
    expect(await takePrefetchedSnapshot(KEYS)).toBeNull();
  });
  // Kills: dropping / loosening the age bound.
  it("older than 15 s: null; exactly 15 s: used", async () => {
    prefetchTradeSnapshot(good(), KEYS, { withGuard: true });
    const s = (await takePrefetchedSnapshot(KEYS))!;
    expect(s.at).toBe(T0);
    prefetchTradeSnapshot(good(), KEYS, { withGuard: true });
    expect(await takePrefetchedSnapshot(KEYS, () => T0 + 15_001)).toBeNull();
    prefetchTradeSnapshot(good(), KEYS, { withGuard: true });
    expect(await takePrefetchedSnapshot(KEYS, () => T0 + 15_000)).not.toBeNull();
  });
  it("nothing prefetched / a failed prefetch: null, never throws", async () => {
    expect(await takePrefetchedSnapshot(KEYS)).toBeNull();
    prefetchTradeSnapshot(conn(async () => { throw new Error("x"); }), KEYS, { withGuard: true });
    const p = takePrefetchedSnapshot(KEYS);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await p).toBeNull();
  });
  it("an in-flight prefetch is awaited", async () => {
    let release!: (r: Resp) => void;
    prefetchTradeSnapshot(conn(() => new Promise<Resp>((r) => { release = r; })), KEYS, { withGuard: true });
    const p = takePrefetchedSnapshot(KEYS);
    release(okResp([info(MARKET), info(TAKER), info(LP), null, null], 5));
    expect((await p)?.slot).toBe(5n);
  });
});

// ── deriveTradeTerms == the old serial readers, on the same bytes ───────────────────────────────────────────────
const snap = (o: Partial<TradeSnapshot> = {}): TradeSnapshot => ({
  keys: KEYS, slot: 1n, startedAt: 1, at: 2, market: MARKET, taker: new Uint8Array(TAKER), lp: new Uint8Array(LP), matcherCtx: CTX,
  guard: null, busyLp: new Uint8Array(LP), ...o,
});
const marketId = readAssetMarketId(MARKET, 0);
void marketId;

/** A copy of a portfolio with its identity fields set. The epoch is bit-packed in the matcher control word: pick a word the app's parser decodes to epoch `epochBit` set. */
function withIdentity(src: Uint8Array, id: bigint, seq: bigint, controlShift: number): Uint8Array {
  const d = new Uint8Array(src);
  const dv = new DataView(d.buffer);
  const cfg = LAYOUT_V22.portfolio.matcherConfigOff;
  dv.setBigUint64(cfg + 104, id, true); // portfolio id (right after the 104 B matcher config)
  dv.setBigUint64(cfg + 112, seq, true); // matcher sequence
  dv.setBigUint64(cfg + 96, 1n << BigInt(controlShift), true); // control word
  return d;
}
const baseOpts = { fee: null, limitsMarketId: null, v21: false, takerMarketIdFromRaw: null };

describe("deriveTradeTerms equals the serial readers", () => {
  beforeEach(() => resetLevGuardCache());
  // Kills: reading identity from the wrong account (taker/lp swapped), or the wrong market id.
  it("identities and market id = readPortfolioIdentity / readAssetMarketId (taker and LP are distinct accounts here)", () => {
    const taker = withIdentity(TAKER, 111n, 222n, 40);
    const lp = withIdentity(LP, 444n, 555n, 41);
    const t = deriveTradeTerms(snap({ taker, lp }), baseOpts);
    expect(t.takerId).toEqual(readPortfolioIdentity(taker));
    expect(t.lpId).toEqual(readPortfolioIdentity(lp));
    expect(t.takerId).toMatchObject({ portfolioId: 111n, matcherSequence: 222n });
    expect(t.lpId).toMatchObject({ portfolioId: 444n, matcherSequence: 555n });
    expect(t.takerId.positionEpoch).not.toBe(t.lpId.positionEpoch);
    expect(t.marketId).toBe(readAssetMarketId(MARKET, 0));
  });
  it("a missing taker or LP is 'account not found', as the serial identity read threw", () => {
    expect(() => deriveTradeTerms(snap({ taker: null }), baseOpts)).toThrow(/account not found/);
    expect(() => deriveTradeTerms(snap({ lp: null }), baseOpts)).toThrow(/account not found/);
  });

  function feeConn(ctx: Uint8Array | null, market: Uint8Array = MARKET) {
    return { getMultipleAccountsInfo: vi.fn(async () => [info(market), ctx ? info(ctx) : null]) };
  }
  const feeCases: Array<[string, { fallback?: bigint; confirmedUtilFeeBps?: bigint; fallbackIncludesBusy?: boolean; strict?: boolean }]> = [
    ["plain", {}],
    ["fallback only", { fallback: 77n }],
    ["confirmed busy rate", { fallback: 77n, confirmedUtilFeeBps: 99n, strict: true }],
    ["confirmed busy 0", { fallback: 77n, confirmedUtilFeeBps: 0n, strict: true }],
    ["strict + fallbackIncludesBusy", { fallback: 77n, confirmedUtilFeeBps: 99n, fallbackIncludesBusy: true, strict: true }],
  ];
  // Kills: any divergence in the fee-cap rule (matcher ctx, confirmed busy, strictness) from fetchTradeFeeBps.
  it.each(feeCases)("fee cap = fetchTradeFeeBps: %s (matcher ctx present and absent)", async (_n, f) => {
    for (const ctx of [CTX, null]) {
      const serial = await fetchTradeFeeBps(feeConn(ctx) as never, KEYS.market, KEYS.matcherCtx, f);
      const t = deriveTradeTerms(snap({ matcherCtx: ctx }), { ...baseOpts, fee: f });
      expect(t.feeBps).toBe(serial);
    }
  });
  function unreadableMarket(): Uint8Array {
    // base fee above the market maximum: resolveTradeFeeBps -> null while the market id still reads.
    const d = new Uint8Array(MARKET);
    new DataView(d.buffer).setBigUint64(C.HEADER_LEN + C.WCFG_TRADE_FEE_BASE_BPS, 60_000n, true);
    expect(decodeMarketEngineView(d)?.tradeFeeBaseBps).toBe(60_000n);
    return d;
  }
  it("unreadable fee inputs: strict -> BusyFeeUnreadableError (as fetchTradeFeeBps strict); non-strict -> the same fallback", async () => {
    const bad = unreadableMarket();
    vi.useFakeTimers();
    try {
      const strictSerial = fetchTradeFeeBps(feeConn(CTX, bad) as never, KEYS.market, KEYS.matcherCtx, { fallback: 77n, strict: true }).catch((e) => e);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await strictSerial).toBeInstanceOf(BusyFeeUnreadableError);
    } finally { vi.useRealTimers(); }
    expect(() => deriveTradeTerms(snap({ market: bad }), { ...baseOpts, fee: { fallback: 77n, strict: true } })).toThrow(BusyFeeUnreadableError);
    for (const f of [{ fallback: 77n }, { fallback: 77n, confirmedUtilFeeBps: 99n }, { fallback: 77n, confirmedUtilFeeBps: 99n, fallbackIncludesBusy: true }, {}]) {
      const serial = await fetchTradeFeeBps(feeConn(CTX, bad) as never, KEYS.market, KEYS.matcherCtx, f);
      expect(deriveTradeTerms(snap({ market: bad }), { ...baseOpts, fee: f }).feeBps).toBe(serial);
    }
  });
  it("no fee options (flag off / not v17): feeBps undefined, nothing resolved", () => {
    expect(deriveTradeTerms(snap(), baseOpts).feeBps).toBeUndefined();
  });

  // Kills: dropping the owner or the non-empty check (a funded stranger address would add the guard tail and fail Custom 132 / sign wrong accounts).
  it("levGuard = levGuardExists on the same account info: wrapper-owned and non-empty only", async () => {
    const cases: Array<[string, TradeSnapshot["guard"]]> = [
      ["wrapper-owned, data", info(new Uint8Array(16))],
      ["owned by a stranger", info(new Uint8Array(16), pk(99))],
      ["wrapper-owned, empty", info(new Uint8Array(0))],
      ["absent", null],
      ["not read", undefined],
    ];
    for (const [, g] of cases) {
      resetLevGuardCache();
      const serial = await levGuardExists({ getAccountInfo: vi.fn(async () => g ?? null) } as never, V22_PROGRAM, V22_SLAB, () => 1);
      expect(deriveTradeTerms(snap({ guard: g as TradeSnapshot["guard"] }), baseOpts).levGuard).toBe(g === undefined ? false : serial);
    }
    expect(deriveTradeTerms(snap({ guard: info(new Uint8Array(16)) }), baseOpts).levGuard).toBe(true);
    expect(deriveTradeTerms(snap({ guard: info(new Uint8Array(16), pk(99)) }), baseOpts).levGuard).toBe(false);
    expect(deriveTradeTerms(snap({ guard: info(new Uint8Array(0)) }), baseOpts).levGuard).toBe(false);
  });

  it("taker facts: hasActiveLegs / positions / funding = parsePortfolio, signedPositionForAsset, readEffectivePosition on the same bytes", async () => {
    const mid = decodeMarketEngineView(MARKET)!.marketId;
    const withLeg = new Uint8Array(v22Portfolio({ side: 0, basis: 5_000_000n, active: true }));
    const flat = new Uint8Array(v22Portfolio({ side: 0, basis: 0n, active: false }));
    for (const taker of [withLeg, flat]) {
      const t = deriveTradeTerms(snap({ taker }), { ...baseOpts, limitsMarketId: mid, v21: true, takerMarketIdFromRaw: mid });
      expect(t.hasActiveLegs).toBe(parsePortfolio(taker).legs.some((l) => l.active));
      expect(t.takerBeforeQ).toBe(signedPositionForAsset(taker, 0, mid));
      expect(t.v21BeforeQ).toBe(signedPositionForAsset(taker, 0, mid));
      expect(t.beforePosQ).toBe(signedPositionForAsset(taker, 0, mid));
      const serial = await readEffectivePosition({ getMultipleAccountsInfo: vi.fn(async () => [info(taker), info(MARKET)]) } as never, KEYS.taker, KEYS.market);
      expect(t.beforeFull).toEqual(serial);
    }
    expect(deriveTradeTerms(snap({ taker: withLeg }), baseOpts).hasActiveLegs).toBe(true);
    expect(deriveTradeTerms(snap({ taker: flat }), baseOpts).hasActiveLegs).toBe(false);
    // not requested -> null (v21 off, limits off)
    const t0 = deriveTradeTerms(snap({ taker: withLeg }), baseOpts);
    expect([t0.takerBeforeQ, t0.v21BeforeQ, t0.beforePosQ]).toEqual([null, null, null]);
  });
});

describe("signedTermsKey: any single term differing changes the key", () => {
  const base = (): TradeTerms => ({
    takerId: { portfolioId: 1n, matcherSequence: 2n, positionEpoch: 3n },
    lpId: { portfolioId: 4n, matcherSequence: 5n, positionEpoch: 6n },
    marketId: 7n, feeBps: 135n, levGuard: true, hasActiveLegs: false,
    takerBeforeQ: 10n, beforePosQ: 11n, v21BeforeQ: 12n,
    beforeFull: { q: 13n, funding: { netPaid: 14n, legs: 1 } },
  });
  it("equal terms (separately built) = equal key", () => {
    expect(signedTermsKey(base())).toBe(signedTermsKey(base()));
  });
  // Kills: leaving any one term out of the key (a stale prefetch differing only in that term would be signed).
  const mutations: Array<[string, (t: TradeTerms) => void]> = [
    ["taker portfolioId", (t) => { t.takerId = { ...t.takerId, portfolioId: 99n }; }],
    ["taker matcherSequence", (t) => { t.takerId = { ...t.takerId, matcherSequence: 99n }; }],
    ["taker positionEpoch", (t) => { t.takerId = { ...t.takerId, positionEpoch: 99n }; }],
    ["lp portfolioId", (t) => { t.lpId = { ...t.lpId, portfolioId: 99n }; }],
    ["lp matcherSequence", (t) => { t.lpId = { ...t.lpId, matcherSequence: 99n }; }],
    ["lp positionEpoch", (t) => { t.lpId = { ...t.lpId, positionEpoch: 99n }; }],
    ["marketId", (t) => { t.marketId = 8n; }],
    ["feeBps value", (t) => { t.feeBps = 136n; }],
    ["feeBps 0 vs none", (t) => { t.feeBps = 0n; }],
    ["feeBps none", (t) => { t.feeBps = undefined; }],
    ["levGuard", (t) => { t.levGuard = false; }],
    ["hasActiveLegs", (t) => { t.hasActiveLegs = true; }],
    ["takerBeforeQ", (t) => { t.takerBeforeQ = 0n; }],
    ["takerBeforeQ null", (t) => { t.takerBeforeQ = null; }],
    ["beforePosQ", (t) => { t.beforePosQ = 0n; }],
    ["v21BeforeQ", (t) => { t.v21BeforeQ = 0n; }],
    ["beforeFull.q", (t) => { t.beforeFull = { q: 0n, funding: t.beforeFull!.funding }; }],
    ["funding netPaid", (t) => { t.beforeFull = { q: 13n, funding: { netPaid: 15n, legs: 1 } }; }],
    ["funding legs", (t) => { t.beforeFull = { q: 13n, funding: { netPaid: 14n, legs: 2 } }; }],
    ["funding null", (t) => { t.beforeFull = { q: 13n, funding: null }; }],
    ["beforeFull null", (t) => { t.beforeFull = null; }],
  ];
  it.each(mutations)("%s", (_n, mutate) => {
    const t = base();
    mutate(t);
    expect(signedTermsKey(t)).not.toBe(signedTermsKey(base()));
  });
});
