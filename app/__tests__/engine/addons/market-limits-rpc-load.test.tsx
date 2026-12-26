// @vitest-environment happy-dom
/**
 * RPC load of an idle /lean page: the Market limits poll over 5 launcher markets (each: relay cfg + risk cfg + LP) with a wallet connected, counted as
 * HTTP requests to the /api/rpc proxy (one per Connection call; the proxy allows 600 per minute per IP) over a 60 s fake-timer window.
 * `lean.getMarkets` / `lean.findAccount` (the base adapter's own reads) are counted at their real request cost, see ADAPTER_REQS.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";
import { SWRConfig } from "swr";
import React from "react";
import { Keypair, PublicKey } from "@solana/web3.js";

const U = 1_000_000n;
const store = vi.hoisted(() => ({ objs: new Map<string, unknown>() }));
const objOf = (b: Buffer) => store.objs.get(b.subarray(0, 24).toString().replace(/\0+$/, ""));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return {
    ...o,
    parseMarket: (b: Buffer) => objOf(b), parsePortfolio: (b: Buffer) => objOf(b),
    companions: {
      ...o.companions,
      feedRelay: { ...o.companions.feedRelay, parseRelayCfg: (b: Buffer) => objOf(b) },
      launcher: { ...o.companions.launcher, parseMarketRecord: (b: Buffer) => objOf(b) },
      riskController: { ...o.companions.riskController, parseRiskCfg: (b: Buffer) => objOf(b), assertCfgBound: () => {}, lpModel: () => ({ lp: { ok: true, W: 0n, eq: 0n, reqL: 0n } }) },
    },
  };
});
import { invalidateReads } from "@/lib/engine/poll";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { RC_CFG_SIZE, RELAY_CFG_SIZE } from "@/lib/engine/addons/views/rc";
import { companions } from "@percolator/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";

let N = 5;
const k = () => Keypair.generate().publicKey;
const progs = { percolator: k(), rc: k(), relay: k(), dex: k(), launcher: k(), launcherCfg: k() };
const wallet = k(), takerPfl = k();
const acct = (tag: string, size = 424) => { const b = Buffer.alloc(size); b.write(tag, 0); return { data: b, owner: progs.percolator, executable: false, lamports: 1 }; };
type Row = { key: PublicKey; info: ReturnType<typeof acct>; program?: PublicKey; size?: number };
const rows: Row[] = [];
const byKey = new Map<string, Row>();
// owner = the program that owns the account (a risk cfg the deployment lists must be owned by the RiskController)
const add = (tag: string, size = 424, program?: PublicKey, obj?: unknown) => { const key = k(); const r = { key, info: { ...acct(tag, size), owner: program ?? progs.percolator }, program, size }; rows.push(r); byKey.set(key.toBase58(), r); store.objs.set(tag, obj); return key; };
const cfgBase = { bump: 255, venueMode: 0, attMaxTier: 1, version: 8, percolator: progs.percolator, dex: progs.dex, riskAuth: wallet, lpAuth: wallet, riskKey: wallet, marketId: 1n, lambdaBps: 10_000n, kinkBps: 5_000n, utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, lTier: 1000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [300n, 600n, 1000n], epochSlots: 12n, minAgeSlots: 0n, t0Slot: 100n, ceilX100: 200n, ceilSlot: 100n, badDebtSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, rcLong: 0n, rcShort: 0n, lastTarget: 200n, padBps: 2000n };
const relayBase = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 5n, lastPushSlot: 0n };
const build = (n: number) => {
  N = n; rows.length = 0; byKey.clear(); store.objs.clear();
for (let i = 0; i < N; i++) {
  const market = add(`mkt${i}`, 424, progs.percolator, {
    markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: (100n << 16n) | (100n << 32n), oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n,
    imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: U, status: 0, premiumEwma: PREM_ZERO + 400n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n });
  const pf = { capital: 5000n * U, totalLockedMm: 0n, legs: [] };
  const lp = add(`lp${i}`, 904, progs.percolator, pf);
  add(`rc${i}`, RC_CFG_SIZE, progs.rc, { ...cfgBase, market, lpPortfolio: lp });
  add(`rl${i}`, RELAY_CFG_SIZE, progs.relay, { ...relayBase, market });
}
add("taker", 904, progs.percolator, { capital: 2000n * U, totalLockedMm: 0n, legs: [] });
byKey.set(takerPfl.toBase58(), rows[rows.length - 1]);
};
build(5);

/** every Connection call = one HTTP POST to /api/rpc */
const hits: Record<string, number> = {};
const hit = (m: string) => { hits[m] = (hits[m] ?? 0) + 1; };
const total = () => Object.values(hits).reduce((a, b) => a + b, 0);
const conn = {
  getAccountInfo: async (a: PublicKey) => { hit("getAccountInfo"); return byKey.get(a.toBase58())?.info ?? null; },
  getMultipleAccountsInfo: async (ks: PublicKey[]) => { hit("getMultipleAccountsInfo"); return ks.map((x) => byKey.get(x.toBase58())?.info ?? null); },
  getSlot: async () => { hit("getSlot"); return 1040; },
  getProgramAccounts: async (p: PublicKey, o: { filters?: { dataSize?: number }[] }) => {
    hit("getProgramAccounts");
    const size = o.filters?.find((f) => f.dataSize)?.dataSize;
    return rows.filter((r) => r.program?.equals(p) && r.size === size).map((r) => ({ pubkey: r.key, account: r.info }));
  },
};
/** the base adapter's reads per call, measured on the real LeanAdapter (getMarkets: getMultipleAccounts + getSlot; findAccount with a hint: getAccountInfo + getMultipleAccounts of the deployment's markets + getSlot) */
const ADAPTER_REQS = { getMarkets: 2, findAccount: 3 };
const lean = {
  deployment: { programs: { percolator: progs.percolator }, dex: progs.dex },
  getMarkets: async () => { for (let i = 0; i < ADAPTER_REQS.getMarkets; i++) hit("adapter.getMarkets"); return []; },
  findAccount: async () => { for (let i = 0; i < ADAPTER_REQS.findAccount; i++) hit("adapter.findAccount"); return { address: takerPfl, positions: [] }; },
};
const ctx = { conn, lean, dep: { feedRelay: progs.relay, risk: { program: progs.rc, cfgs: [] as PublicKey[] }, launcher: { program: progs.launcher, cfg: progs.launcherCfg } } } as unknown as AddonsContext;
const swr = ({ children }: { children: React.ReactNode }) => React.createElement(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } }, children);
const setHidden = (h: boolean) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") }); Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); document.dispatchEvent(new Event("visibilitychange")); };

// audit B-1: these markets have no launcher record, so the deployment must list their cfgs for them to be used
const listCfgs = () => { (ctx.dep as unknown as { risk: { cfgs: PublicKey[] } }).risk.cfgs = rows.filter((r) => r.program?.equals(progs.rc)).map((r) => r.key); };
beforeEach(() => { invalidateReads(); build(5); listCfgs(); vi.useFakeTimers(); for (const m of Object.keys(hits)) delete hits[m]; setHidden(false); });
afterEach(() => { cleanup(); vi.useRealTimers(); setHidden(false); });

describe("idle /lean page: RPC requests per minute of the Market limits poll (5 markets, wallet connected)", () => {
  it("renders the 5 markets (the fixture is real enough)", async () => {
    const h = renderHook(() => useMarketLimits(ctx, wallet), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.result.current.items).toHaveLength(N);
    expect(h.result.current.items![0].trading?.stage).toBe("ready");
  });
  it("a launcher market with neither relay nor risk cfg is listed to its creator with stage 'not set up' (class 0 markets can be enabled too), and to nobody else", async () => {
    const creator = wallet, strangers = add("mktStranger", 424, progs.percolator, { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1_000n, liqFeeBps: 50n, status: 0, premiumEwma: 0n });
    add("recordStranger", companions.launcher.MARKET_RECORD_SIZE, progs.launcher, { cfg: progs.launcherCfg, market: strangers, creator: k(), verified: 1 });
    const mk = add("mktClass0", 424, progs.percolator, { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1_000n, liqFeeBps: 50n, status: 0, premiumEwma: PREM_ZERO + 400n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n });
    add("record0", companions.launcher.MARKET_RECORD_SIZE, progs.launcher, { cfg: progs.launcherCfg, market: mk, creator, verified: 1 });
    add("recordOtherCfg", companions.launcher.MARKET_RECORD_SIZE, progs.launcher, { cfg: k(), market: k(), creator: k(), verified: 1 });
    add("recordNotActivated", companions.launcher.MARKET_RECORD_SIZE, progs.launcher, { cfg: progs.launcherCfg, market: k(), creator: k(), verified: 0 });
    invalidateReads(); // rows were added after the beforeEach read
    const h = renderHook(() => useMarketLimits(ctx, wallet), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(1_000);
    const it0 = h.result.current.items!.find((i) => i.address.equals(mk))!;
    expect(h.result.current.items).toHaveLength(N + 1); // not the other cfg's record, not the unactivated one, not a stranger's market that is not open
    expect(h.result.current.items!.some((i) => i.address.equals(strangers))).toBe(false);
    expect(it0.creator!.equals(creator)).toBe(true);
    expect(it0.trading?.stage).toBe("no-risk");
    expect(it0.margins).toEqual({ imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1_000n, markPrice: 100_000_000n, maxMoveBps: 5n }) // minMm + mark: the Enable form's 'what always stays' is computed from them;
    expect(it0.riskCfg).toBeNull();
  });
  it("<= 60 requests in a 60 s window", async () => {
    renderHook(() => useMarketLimits(ctx, wallet), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(60_000);
    console.info(`RPC LOAD 60 s, ${N} markets: ${total()} requests`, JSON.stringify(hits));
    expect(total()).toBeLessThanOrEqual(60);
  });
  it("no polling while the tab is hidden; one read when it is shown again", async () => {
    const h = renderHook(() => useMarketLimits(ctx, wallet), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(1_000);
    setHidden(true);
    const before = total();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(total() - before).toBe(0);
    setHidden(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(total() - before).toBeGreaterThan(0);
    expect(h.result.current.items).toHaveLength(N);
  });
  it("a cycle's market and account reads are batched: requests per cycle do not grow with the number of markets", async () => {
    renderHook(() => useMarketLimits(ctx, wallet, 1_000_000), { wrapper: swr }); // one cycle only
    await vi.advanceTimersByTimeAsync(1_000);
    const one = total();
    console.info(`RPC LOAD one cycle, ${N} markets: ${one}`, JSON.stringify(hits));
    expect(one).toBeLessThanOrEqual(ADAPTER_REQS.getMarkets + ADAPTER_REQS.findAccount + 6);
    // 20 markets cost the same requests (the 100-key batch holds them): the market count does not scale the load
    cleanup(); for (const m of Object.keys(hits)) delete hits[m]; invalidateReads(); build(20); listCfgs();
    renderHook(() => useMarketLimits(ctx, wallet, 1_000_000), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(1_000);
    console.info(`RPC LOAD one cycle, 20 markets: ${total()}`, JSON.stringify(hits));
    expect(total()).toBeLessThanOrEqual(one + 1); // one more request per 100 accounts, not per market
  });
});
