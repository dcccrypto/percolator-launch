// @vitest-environment node
/** User-token markets in the market lists: listed by their feed (never by record.verified), with and without the feed API; a stranger's class-0 market stays hidden. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { AdapterOff, ADAPTER_CFG_SIZE, MktOff, MARKET_SIZE, MAGIC, deriveOracleAuth, companions } from "@percolator/lean";
import { readMarketItems, marketName, listIncomplete, feedUnchecked, visibleItems } from "@/lib/engine/addons/views/read";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { priceSourceLine } from "@/lib/engine/addons/views/price-source";
import { listLauncherMarkets } from "@/lib/engine/addons/launcher/reads";
import { invalidateReads } from "@/lib/engine/poll";
import { resetFeedCache } from "@/lib/feeds/client";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import type { AddonsContext } from "@/lib/engine/addons/context";

const { launcher: L, riskController: RC } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), oracleAdapter: k(), dex: k(), launcher: k(), cfg: k(), creator: k(), pushfeed: k(), rc: k(), quote: k() };
const mint = k().toBase58(), feedKey = k();
const listed = { feed: feedKey.toBase58(), mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: ["copycat"] };

type Row = { key: PublicKey; owner: PublicKey; data: Buffer };
let rows: Row[] = [];
const add = (owner: PublicKey, data: Buffer, key = k()) => { rows.push({ key, owner, data }); return key; };
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);
interface Terms { verified?: number; feed?: PublicKey; alpha?: bigint; maxDev?: bigint; maxAge?: bigint; maxMove?: bigint; staleness?: bigint; funding?: bigint; auth?: PublicKey; lastSlot?: bigint; riskCfg?: boolean; flags?: number; conf?: bigint; feedType?: number; feedOwner?: PublicKey; boundTo?: PublicKey; adapterOwner?: PublicKey; marketOwner?: PublicKey; dex?: PublicKey }
/** one launcher record with its market and adapter cfg, by default a healthy user market */
const world = (o: Terms = {}) => {
  const market = k(), adp = k();
  const m = Buffer.alloc(MARKET_SIZE); m.writeUInt32LE(MAGIC.MARKET, MktOff.magic); (o.dex ?? P.dex).toBuffer().copy(m, MktOff.dex); (o.auth ?? deriveOracleAuth(P.oracleAdapter, adp)[0]).toBuffer().copy(m, MktOff.oracleAuth);
  u64(m, MktOff.markPrice, 23_000_000n); u64(m, MktOff.lastOracleSlot, o.lastSlot ?? 4_900n); u64(m, MktOff.maxStaleness, o.staleness ?? 1500n); u64(m, MktOff.maxMoveBps, o.maxMove ?? 20n);
  u64(m, MktOff.imBps, 2000n); u64(m, MktOff.mmBps, 1000n); u64(m, MktOff.tradeFeeBps, 10n);
  add(o.marketOwner ?? P.percolator, m, market);
  const a = Buffer.alloc(ADAPTER_CFG_SIZE); a.writeUInt32LE(MAGIC.ADAPTER, AdapterOff.magic); P.percolator.toBuffer().copy(a, AdapterOff.percProg); (o.boundTo ?? market).toBuffer().copy(a, AdapterOff.market); a[AdapterOff.flags] = o.flags ?? 0; a[AdapterOff.feedType] = o.feedType ?? 0;
  (o.feed ?? feedKey).toBuffer().copy(a, AdapterOff.feedAccount); (o.feedOwner ?? P.pushfeed).toBuffer().copy(a, AdapterOff.feedOwner);
  u64(a, AdapterOff.maxFeedAge, o.maxAge ?? 150n); u64(a, AdapterOff.maxConfBps, o.conf ?? 102n); u64(a, AdapterOff.fundingBpsPerStep, o.funding ?? 0n); u64(a, AdapterOff.ewmaAlphaBps, o.alpha ?? 5000n); u64(a, AdapterOff.ewmaMaxDevBps, o.maxDev ?? 500n);
  add(o.adapterOwner ?? P.oracleAdapter, a, adp);
  const r = Buffer.alloc(L.MARKET_RECORD_SIZE); r.writeUInt32LE(0x524d4c50, 0); r[5] = o.verified ?? 0; P.cfg.toBuffer().copy(r, 8); market.toBuffer().copy(r, 40); P.creator.toBuffer().copy(r, 72); adp.toBuffer().copy(r, 176);
  const record = add(P.launcher, r);
  if (o.riskCfg) {
    const c = Buffer.alloc(RC.RC_CFG_SIZE); c.writeUInt32LE(0x43524c50, 0); c[7] = 6; P.percolator.toBuffer().copy(c, 8); P.dex.toBuffer().copy(c, 40); market.toBuffer().copy(c, 72); k().toBuffer().copy(c, 104);
    P.creator.toBuffer().copy(c, 136); P.creator.toBuffer().copy(c, 168); P.creator.toBuffer().copy(c, 200); add(P.rc, c);
  }
  return { market, record };
};
const info = (r?: Row) => (r ? { data: r.data, owner: r.owner, executable: false, lamports: 1 } : null);
const ctx = () => {
  const get = (a: PublicKey) => info(rows.find((r) => r.key.equals(a)));
  const conn = {
    getAccountInfo: async (a: PublicKey) => get(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get), getSlot: async () => 5_000,
    getProgramAccounts: async (p: PublicKey, o: { filters?: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] } = {}) => rows.filter((r) => r.owner.equals(p) && (o.filters ?? []).every((f) =>
      (f.dataSize === undefined || r.data.length === f.dataSize) && (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))))).map((r) => ({ pubkey: r.key, account: info(r)! })),
  };
  const lean = { deployment: { programs: { percolator: P.percolator, oracleAdapter: P.oracleAdapter }, dex: P.dex, quoteMint: P.quote }, getMarkets: async () => [], findAccount: async () => null };
  return { conn, lean, dep: { risk: { program: P.rc }, launcher: { program: P.launcher, cfg: P.cfg } } } as unknown as AddonsContext;
};
const api = vi.fn();
const up = () => api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: "s", feeds: [listed] })));
const down = () => api.mockRejectedValue(new Error("ECONNREFUSED"));
const items = async () => { invalidateReads(); return visibleItems(await readMarketItems(ctx(), null), null); };
beforeEach(() => { rows = []; resetFeedCache(); api.mockReset(); up(); vi.stubGlobal("fetch", api); });
afterEach(() => vi.unstubAllGlobals());

describe("market list", () => {
  it("a user market is listed with its token, flags, mint in the name, creator and record, though never verified", async () => {
    const w = world();
    const [it0] = await items();
    expect(it0).toMatchObject({ displaySymbol: "1MBONK", mint, tier: "thin", flags: ["copycat"], smoothed: true, unitExp: -12, relayCfg: null });
    expect(it0.creator?.equals(P.creator)).toBe(true);
    expect(it0.record?.equals(w.record)).toBe(true);
    expect(it0.trading?.stage).toBe("no-risk"); // the creator can enable trading on it
    expect(marketName(it0, [it0])).toBe(`1MBONK (${mint.slice(0, 4)})-PERP`);
    expect(priceSourceLine(it0)).toMatch(/PushFeed/);
    expect(isMarketStale(it0)).toBe(false);
  });
  it("its price age comes from the market: older than maxStaleness is paused", async () => {
    world({ lastSlot: 3_000n });
    expect(isMarketStale((await items())[0])).toBe(true);
  });
  it("without the feed API the rest of the list still loads and the user market is hidden; after one good answer it stays", async () => {
    const major = world({ verified: 1 }), user = world({ riskCfg: true });
    down();
    expect((await items()).map((i) => i.address.toBase58())).toEqual([major.market.toBase58()]);
    resetFeedCache(); up();
    expect((await items()).map((i) => i.address.toBase58()).sort()).toEqual([major.market.toBase58(), user.market.toBase58()].sort());
    vi.useFakeTimers({ now: Date.now() + 60_000 }); down();
    try { expect(await items()).toHaveLength(2); } finally { vi.useRealTimers(); }
  });
  it("while the feed list cannot be read, only the market and creator it concerns are marked; a deployment without user feeds marks nothing", async () => {
    const major = world({ verified: 1 }); down();
    expect(feedUnchecked(await items(), P.creator.toBase58())).toBe(false); // no user market: nothing can be missing
    const user = world(); resetFeedCache();
    const list = await items();
    expect(listIncomplete(list)).toBe(false);
    expect([user.market, P.creator, major.market, k()].map((x) => feedUnchecked(list, x.toBase58()))).toEqual([true, true, false, false]);
    resetFeedCache(); up();
    expect(feedUnchecked(await items(), user.market.toBase58())).toBe(false);
    resetFeedCache(); api.mockImplementation(async () => new Response(JSON.stringify({ error: "x", off: true }), { status: 503 }));
    expect(feedUnchecked(await items(), user.market.toBase58())).toBe(false);
  });
  it("the provider's reordered copy keeps the unchecked mark", async () => {
    const user = world({ riskCfg: false }); down();
    invalidateReads(); const read = await readMarketItems(ctx(), null);
    expect(feedUnchecked(withStaleMarkets(read), user.market.toBase58())).toBe(true);
  });
  it("an unflagged token named like another market's asset carries its mint", async () => {
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: "s", feeds: [{ ...listed, flags: [] }] })));
    const major = world({ verified: 1 }), user = world();
    const c = ctx(); (c.lean as unknown as { getMarkets: () => Promise<unknown[]> }).getMarkets = async () => [{ address: major.market, symbol: "1MBONK-PERP" }];
    invalidateReads(); const all = await readMarketItems(c, null);
    expect(all.find((x) => x.address.equals(user.market))).toMatchObject({ asset: `1MBONK (${mint.slice(0, 4)})`, label: `1MBONK (${mint.slice(0, 4)})` });
    expect(all.find((x) => x.address.equals(major.market))?.asset).toBe("1MBONK");
  });
  it("a stranger's class-0 market stays hidden, risk controller or not", async () => {
    world({ feed: k(), riskCfg: true });
    expect(await items()).toEqual([]);
  });
  it("but the wallet that can withdraw its liquidity, or holds a position in it, still sees it", async () => {
    world({ feed: k(), riskCfg: true });
    invalidateReads(); const all = await readMarketItems(ctx(), null);
    expect(all.map((x) => x.unlisted)).toEqual([true]);
    expect(visibleItems(all, k())).toEqual([]);
    expect(visibleItems(all, P.creator)).toEqual(all);
    const held = [{ ...all[0], position: { side: "long" as const, notional: 1n } }];
    expect(visibleItems(held, null)).toEqual(held);
  });
  it.each<[string, Terms]>([
    ["no smoothing", { alpha: 0n }], ["a deviation clamp too tight for the price move", { maxDev: 0n }], ["an old price accepted", { maxAge: 151n }], ["funding", { funding: 1n }],
    ["a price move above 100 bps", { maxMove: 101n }], ["staleness under 316", { staleness: 315n }], ["another oracle authority", { auth: k() }],
    ["an adapter owned by another program", { adapterOwner: k() }], ["a market owned by another program", { marketOwner: k() }], ["an adapter bound to another market", { boundTo: k() }],
    ["a feed owned by another program", { feedOwner: k() }], ["a quote leg", { flags: 1 }], ["hybrid after hours", { flags: 8 }], ["a wide confidence accepted", { conf: 201n }],
    ["smoothing weight under 50%", { alpha: 4999n }], ["another matcher", { dex: k() }], ["a feed type other than custom", { feedType: 1 }],
  ])("a market on a listed feed with %s is not listed", async (_n, terms) => {
    world({ ...terms, riskCfg: true });
    expect(await items()).toEqual([]);
  });
});

describe("launcher list", () => {
  it("shows the user market as a user token, not as verified", async () => {
    const w = world();
    invalidateReads();
    const [m] = await listLauncherMarkets(ctx());
    expect(m.market.equals(w.market)).toBe(true);
    expect(m).toMatchObject({ verified: false, feedLabel: `1MBONK (${mint.slice(0, 4)}) price feed` });
    expect(m.user?.mint).toBe(mint);
    down(); resetFeedCache(); invalidateReads();
    expect(await listLauncherMarkets(ctx())).toEqual([]);
  });
});
