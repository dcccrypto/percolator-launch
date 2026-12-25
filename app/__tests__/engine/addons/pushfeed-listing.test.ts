// @vitest-environment node
/** User-token markets in the market lists: listed by their feed (never by record.verified), with and without the feed API; a stranger's class-0 market stays hidden. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { AdapterOff, ADAPTER_CFG_SIZE, MktOff, MARKET_SIZE, MAGIC, deriveOracleAuth, companions } from "@percolator/lean";
import { readMarketItems, marketName, listIncomplete, feedUnchecked, visibleItems } from "@/lib/engine/addons/views/read";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { priceSourceLine } from "@/lib/engine/addons/views/price-source";
import { listLauncherMarkets, launcherUnchecked } from "@/lib/engine/addons/launcher/reads";
import { uncheckedKey } from "@/lib/engine/addons/views/read";
import { openBlockLine, marketWarnings, oiCapAbove } from "@/lib/engine/addons/views/user-price";
import { tradeGate } from "@/lib/engine/addons/views/quote";
import { USER_LAUNCH } from "@/lib/engine/addons/launcher/plans";
import { fixtureLimits } from "./limits-fixture";
import { rcCfgBytes, portfolioBytes } from "./rc-bytes";
import { invalidateReads } from "@/lib/engine/poll";
import { resetFeedCache } from "@/lib/feeds/client";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import type { AddonsContext } from "@/lib/engine/addons/context";

const { launcher: L, riskController: RC } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), oracleAdapter: k(), dex: k(), launcher: k(), cfg: k(), creator: k(), lpAuth: k(), pushfeed: k(), rc: k(), quote: k() };
const mint = k().toBase58(), feedKey = k();
const listed = { feed: feedKey.toBase58(), mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: ["copycat"] };

type Row = { key: PublicKey; owner: PublicKey; data: Buffer };
let rows: Row[] = [];
const add = (owner: PublicKey, data: Buffer, key = k()) => { rows.push({ key, owner, data }); return key; };
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);
interface Terms { verified?: number; feed?: PublicKey; alpha?: bigint; maxDev?: bigint; maxAge?: bigint; maxMove?: bigint; staleness?: bigint; funding?: bigint; auth?: PublicKey; lastSlot?: bigint; riskCfg?: boolean; flags?: number; conf?: bigint; feedType?: number; feedOwner?: PublicKey; boundTo?: PublicKey; adapterOwner?: PublicKey; marketOwner?: PublicKey; dex?: PublicKey;
  mark?: bigint; price?: bigint; priceSlot?: bigint; paused?: boolean; noFeed?: boolean; feedAccountOwner?: PublicKey; im?: bigint; mm?: bigint; maxOi?: bigint; bumpOff?: number; lp?: boolean }
/** the PushFeed account the adapter reads: price @8, publish slot @24, paused @37 (the chain is at slot 5000) */
const feedAccount = (o: Terms) => {
  const b = Buffer.alloc(512); b.write("FEED", 0); b.write("PFDA", 32); u64(b, 8, o.price ?? 23_000_000n); u64(b, 24, o.priceSlot ?? 4_990n); b[37] = o.paused ? 1 : 0;
  return b;
};
/** the adapter terms the create form used to pin for a user token (the keeper's own numbers) */
const USER_ADAPTER = { maxFeedAge: 150n, maxConfBps: 102n, ewmaAlphaBps: 5000n, ewmaMaxDevBps: 500n };
const formTerms = { im: USER_LAUNCH.imBps, mm: USER_LAUNCH.mmBps, maxMove: USER_LAUNCH.maxMoveBps, staleness: USER_LAUNCH.maxStaleness, maxAge: USER_ADAPTER.maxFeedAge, conf: USER_ADAPTER.maxConfBps, alpha: USER_ADAPTER.ewmaAlphaBps, maxDev: USER_ADAPTER.ewmaMaxDevBps };
/** one launcher record with its market and adapter cfg, by default a healthy user market */
const world = (o: Terms = {}) => {
  const market = k(), adp = k();
  const m = Buffer.alloc(MARKET_SIZE); m.writeUInt32LE(MAGIC.MARKET, MktOff.magic); (o.dex ?? P.dex).toBuffer().copy(m, MktOff.dex); (o.auth ?? deriveOracleAuth(P.oracleAdapter, adp)[0]).toBuffer().copy(m, MktOff.oracleAuth);
  u64(m, MktOff.markPrice, o.mark ?? 23_000_000n); u64(m, MktOff.maxOi, o.maxOi ?? 100_000_000n); u64(m, MktOff.lastOracleSlot, o.lastSlot ?? 4_900n); u64(m, MktOff.maxStaleness, o.staleness ?? 1500n); u64(m, MktOff.maxMoveBps, o.maxMove ?? USER_LAUNCH.maxMoveBps);
  u64(m, MktOff.imBps, o.im ?? 2000n); u64(m, MktOff.mmBps, o.mm ?? 1000n); u64(m, MktOff.tradeFeeBps, 10n);
  u64(m, MktOff.marketId, 1n); // the number the pool's cfg names (rcCfgBytes)
  add(o.marketOwner ?? P.percolator, m, market);
  const a = Buffer.alloc(ADAPTER_CFG_SIZE); a.writeUInt32LE(MAGIC.ADAPTER, AdapterOff.magic); P.percolator.toBuffer().copy(a, AdapterOff.percProg); (o.boundTo ?? market).toBuffer().copy(a, AdapterOff.market); a[AdapterOff.flags] = o.flags ?? 0; a[AdapterOff.pdaBump] = deriveOracleAuth(P.oracleAdapter, adp)[1] - (o.bumpOff ?? 0); a[AdapterOff.feedType] = o.feedType ?? 0;
  (o.feed ?? feedKey).toBuffer().copy(a, AdapterOff.feedAccount); (o.feedOwner ?? P.pushfeed).toBuffer().copy(a, AdapterOff.feedOwner);
  u64(a, AdapterOff.maxFeedAge, o.maxAge ?? 150n); u64(a, AdapterOff.maxConfBps, o.conf ?? 102n); u64(a, AdapterOff.fundingBps, o.funding ?? 0n); u64(a, AdapterOff.ewmaAlphaBps, o.alpha ?? 5000n); u64(a, AdapterOff.ewmaMaxDevBps, o.maxDev ?? 500n);
  add(o.adapterOwner ?? P.oracleAdapter, a, adp);
  if (!o.noFeed && !rows.some((x) => x.key.equals(o.feed ?? feedKey))) add(o.feedAccountOwner ?? P.pushfeed, feedAccount(o), o.feed ?? feedKey);
  const r = Buffer.alloc(L.MARKET_RECORD_SIZE); r.writeUInt32LE(0x524d4c50, 0); r[5] = o.verified ?? 0; P.cfg.toBuffer().copy(r, 8); market.toBuffer().copy(r, 40); P.creator.toBuffer().copy(r, 72); adp.toBuffer().copy(r, 176);
  const record = add(P.launcher, r);
  if (o.riskCfg) {
    const lp = k(), c = rcCfgBytes({ percolator: P.percolator, dex: P.dex, market, lpPortfolio: lp, lpAuth: P.lpAuth });
    if (o.lp) { // the LP's portfolio and non-zero dials, so the limits read (and with it the taker record) works
      add(P.percolator, portfolioBytes({ dex: P.dex, owner: P.creator }), lp);
      for (const [at, v] of [[240, 10_000n], [248, 5_000n], [256, 200n], [264, 20n], [272, 200n], [280, 2000n], [288, 5_000_000_000n], [296, 20_000_000_000n], [304, 100_000_000_000n], [312, 500n], [320, 1000n], [328, 2000n], [336, 12n], [344, 500n], [360, 200n], [368, 100n], [424, 216_000n], [432, 200_000_000n], [456, 500n]] as const) u64(c, at, v);
    }
    add(P.rc, c, RC.deriveRiskCfg(P.rc, market, P.creator)[0]);
  }
  return { market, record };
};
const info = (r?: Row) => (r ? { data: r.data, owner: r.owner, executable: false, lamports: 1 } : null);
type Wallet = { address: PublicKey; positions: { marketId: string; marketAddress?: string; side: "long"; notional: bigint }[] } | null;
const ctx = (findAccount: () => Promise<Wallet> = async () => null) => {
  const get = (a: PublicKey) => info(rows.find((r) => r.key.equals(a)));
  const conn = {
    getAccountInfo: async (a: PublicKey) => get(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get), getSlot: async () => 5_000,
    getProgramAccounts: async (p: PublicKey, o: { filters?: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] } = {}) => rows.filter((r) => r.owner.equals(p) && (o.filters ?? []).every((f) =>
      (f.dataSize === undefined || r.data.length === f.dataSize) && (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))))).map((r) => ({ pubkey: r.key, account: info(r)! })),
  };
  const lean = { deployment: { programs: { percolator: P.percolator, oracleAdapter: P.oracleAdapter }, dex: P.dex, quoteMint: P.quote }, getMarkets: async () => [], findAccount };
  return { conn, lean, dep: { risk: { program: P.rc }, launcher: { program: P.launcher, cfg: P.cfg } } } as unknown as AddonsContext;
};
const api = vi.fn();
const up = () => api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: "s", feeds: [listed] })));
const down = () => api.mockRejectedValue(new Error("ECONNREFUSED"));
/** the list as the markets' creator is shown it: a market that is not open yet is nobody else's business (visibleItems). The creator is not the cfg's liquidity wallet here, so an unlisted market stays hidden */
const items = async () => { invalidateReads(); return visibleItems(await readMarketItems(ctx(), null), P.creator); };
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
    invalidateReads(); const all = await readMarketItems(ctx(), null);
    expect([visibleItems(all, null), visibleItems(all, k())]).toEqual([[], []]); // not open yet: the creator's only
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
    expect(visibleItems(all, P.lpAuth)).toEqual(all);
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
  it("costs the same few requests however many markets there are, each on a feed of its own", async () => {
    const cost = async (n: number) => {
      rows = []; for (let i = 0; i < n; i++) world({ feed: k() });
      invalidateReads(); resetFeedCache();
      const c = ctx(), conn = c.conn as unknown as Record<string, (...a: unknown[]) => unknown>; let calls = 0;
      for (const m of ["getAccountInfo", "getMultipleAccountsInfo"]) { const real = conn[m]!; conn[m] = (...a) => { calls++; return real(...a); }; }
      await listLauncherMarkets(c); return calls;
    };
    const few = await cost(2);
    expect(await cost(12)).toBe(few); expect(few).toBeLessThanOrEqual(5);
  });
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

describe("a mark against its feed", () => {
  const one = async () => (await items())[0];
  it.each<[string, Terms]>([
    ["5x the feed", { mark: 115_000_000n }], ["a fifth of the feed", { mark: 4_600_000n }], ["just over 10% above", { mark: 25_300_001n }], ["just over 10% below", { mark: 20_699_999n }],
    ["5x the feed and the slowest move", { mark: 115_000_000n, maxMove: 50n }],
  ])("a mark %s is listed, marked far, and cannot be opened", async (_n, terms) => {
    world(terms);
    const it0 = await one();
    expect(it0.priceCheck).toBe("far");
    expect(openBlockLine(it0)).toBe("This market's price is still far from the token's price. Opening is paused until it catches up. Closing and withdrawing still work.");
    expect(marketWarnings(it0)).toContain("price far from the token's price");
    const [row] = await listLauncherMarkets(ctx());
    expect(row.priceCheck).toBe("far");
  });
  it("a mark up to 10% away is normal", async () => {
    for (const mark of [25_300_000n, 20_700_000n, 23_000_000n]) {
      rows = []; world({ mark });
      const it0 = await one();
      expect([it0.priceCheck, openBlockLine(it0)]).toEqual([undefined, null]);
      expect((await listLauncherMarkets(ctx()))[0].priceCheck).toBeUndefined();
    }
  });
  it("it comes back by itself when the gap closes", async () => {
    world({ mark: 115_000_000n });
    expect((await one()).priceCheck).toBe("far");
    rows.find((r) => r.owner.equals(P.percolator))!.data.writeBigUInt64LE(23_100_000n, MktOff.markPrice);
    expect((await one()).priceCheck).toBeUndefined();
  });
  it.each<[string, Terms]>([
    ["no price yet", { price: 0n }], ["a price 151 slots old", { priceSlot: 4_849n }], ["a paused feed", { paused: true }], ["no feed account", { noFeed: true }],
    ["a feed account of another program", { feedAccountOwner: k() }],
  ])("a feed with %s: the price cannot be checked, so no opening", async (_n, terms) => {
    world(terms);
    const it0 = await one();
    expect(it0.priceCheck).toBe("no-price");
    expect(openBlockLine(it0)).toMatch(/no current price.*Opening is paused/);
    expect((await listLauncherMarkets(ctx()))[0].priceCheck).toBe("no-price");
  });
  it("a price 150 slots old is current", async () => {
    world({ priceSlot: 4_850n });
    expect((await one()).priceCheck).toBeUndefined();
  });
});

describe("the keeper's terms", () => {
  it.each<[string, Terms]>([
    ["a feed age under 50 slots", { maxAge: 49n }], ["a confidence under 50 bps", { conf: 49n }], ["a price that never moves", { maxMove: 0n }], ["a move under 50 bps", { maxMove: 49n }], ["initial margin under 10%", { im: 999n }],
    ["maintenance margin under 5%", { mm: 499n }], ["staleness over 1500", { staleness: 1501n }], ["a non-canonical adapter bump", { bumpOff: 1 }],
    ["hardly any smoothing", { alpha: 7_501n }], ["a spike limit over 10%", { maxDev: 1_001n }],
  ])("a market with %s is not listed", async (_n, terms) => {
    world({ ...terms, riskCfg: true });
    expect(await items()).toEqual([]);
    expect(await listLauncherMarkets(ctx())).toEqual([]);
  });
  it.each<[string, Terms]>([
    ["the lowest bounds", { maxAge: 50n, conf: 50n, maxMove: 50n, im: 1000n, mm: 500n, staleness: 316n }],
    ["the highest bounds", { maxAge: 150n, conf: 200n, maxMove: 100n, staleness: 1500n, alpha: 7_500n, maxDev: 1_000n }],
    ["the create form's own terms", { ...formTerms }],
  ])("a market at %s is listed", async (_n, terms) => {
    world(terms);
    expect((await items()).map((i) => i.unlisted)).toEqual([undefined]);
  });
  it("an open interest cap above what the form allows for the token is listed with a label", async () => {
    world({ maxOi: 1_086_956_522n }); // a thin token: just over $25,000 at $23
    const it0 = (await items())[0];
    expect([it0.oiCapAbove, marketWarnings(it0)]).toEqual([true, ["large open interest cap for this token"]]);
    expect((await listLauncherMarkets(ctx()))[0].oiCapAbove).toBe(true);
    rows = []; world({ maxOi: 1_086_956_521n });
    expect((await items())[0].oiCapAbove).toBeUndefined();
    expect([oiCapAbove(1_086_956_522n, 23_000_000n, "standard"), oiCapAbove(100_000_000_001n, 1_000_000n, "standard")]).toEqual([false, true]);
  });
});

describe("a failed wallet read never hides a market as not yours", () => {
  const account: Wallet = { address: k(), positions: [] };
  const read = async (findAccount: () => Promise<Wallet>) => { invalidateReads(); const owner = P.pushfeed; return visibleItems(await readMarketItems(ctx(findAccount), owner), owner); };
  const failed = async (): Promise<Wallet> => { throw new Error("429 Too Many Requests"); };
  it("the trading account cannot be looked up: the unlisted market is said as unchecked", async () => {
    const w = world({ feed: k(), riskCfg: true });
    const list = await read(failed);
    expect(list).toEqual([]);
    expect(feedUnchecked(list, w.market.toBase58())).toBe(true);
    expect(feedUnchecked(withStaleMarkets(list), w.market.toBase58())).toBe(true); // the provider's copy keeps it
    expect(uncheckedKey(list)).toBe(w.market.toBase58());
  });
  it("the taker record cannot be read: the same", async () => {
    const w = world({ feed: k(), riskCfg: true }); // the LP portfolio of this cfg is not there: the limits read fails
    const list = await read(async () => account);
    expect(feedUnchecked(list, w.market.toBase58())).toBe(true);
  });
  it("the account cannot be looked up and the market has no risk controller: still said as unchecked", async () => {
    const w = world({ feed: k() });
    expect(feedUnchecked(await read(failed), w.market.toBase58())).toBe(true);
  });
  it("a wallet known to be flat, or none connected: hidden, and nothing is unchecked", async () => {
    const w = world({ feed: k(), riskCfg: true, lp: true });
    for (const list of [await read(async () => account), await read(async () => null), await items()]) {
      expect(list).toEqual([]);
      expect(feedUnchecked(list, w.market.toBase58())).toBe(false);
    }
  });
  it.each([true, false])("a leg on it in the wallet's account (risk controller %s): shown, and no more can be opened", async (riskCfg) => {
    const w = world({ feed: k(), riskCfg });
    const list = await read(async () => ({ address: k(), positions: [{ marketId: "x", marketAddress: w.market.toBase58(), side: "long", notional: 1n }] }));
    expect(list.map((x) => x.address.toBase58())).toEqual([w.market.toBase58()]);
    expect(openBlockLine(list[0])).toMatch(/not listed.*Opening is paused/);
  });
});

describe("an older copy of the feed list", () => {
  it("a market whose feed is not in it could not be checked; one that is stays listed", async () => {
    const old = world();
    expect(await items()).toHaveLength(1);
    expect(await listLauncherMarkets(ctx())).toHaveLength(1);
    const fresh = world({ feed: k() }); // its feed was made after the copy
    vi.useFakeTimers({ now: Date.now() + 60_000 }); down();
    try {
      const list = await items();
      expect(list.map((i) => i.address.toBase58())).toEqual([old.market.toBase58()]);
      expect([fresh.market, P.creator, old.market].map((x) => feedUnchecked(list, x.toBase58()))).toEqual([true, true, false]);
      invalidateReads();
      const table = await listLauncherMarkets(ctx());
      expect([table.length, launcherUnchecked(table)]).toEqual([1, true]);
    } finally { vi.useRealTimers(); }
    resetFeedCache(); up(); invalidateReads();
    expect(launcherUnchecked(await listLauncherMarkets(ctx()))).toBe(false);
  });
});

describe("a feed the server cannot say anything about yet", () => {
  it("only the market on that feed, and its creator, could not be checked; one on a feed nobody knows is simply not listed", async () => {
    const old = world(), feed = k(), waiting = world({ feed }), stranger = world({ feed: k() });
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: "s", feeds: [listed], unread: [feed.toBase58()] })));
    const list = await items();
    expect(list.map((i) => i.address.toBase58())).toEqual([old.market.toBase58()]);
    expect([waiting.market, P.creator, stranger.market, old.market].map((x) => feedUnchecked(list, x.toBase58()))).toEqual([true, true, false, false]);
    invalidateReads();
    expect(launcherUnchecked(await listLauncherMarkets(ctx()))).toBe(true);
  });
  it("also when no feed at all is explained", async () => {
    const feed = k(), waiting = world({ feed });
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: "s", feeds: [], unread: [feed.toBase58()] })));
    expect(feedUnchecked(await items(), waiting.market.toBase58())).toBe(true);
  });
});

describe("opening is held, exits are not", () => {
  const flat = { ...fixtureLimits, taker: { signed: 0n, recSigned: 0n } }, long = { ...fixtureLimits, taker: { signed: 5_000_000n, recSigned: 5_000_000n } };
  it("blocks an order that opens or grows, with the reason; a reduction goes", () => {
    expect(tradeGate(flat, true, 1_000_000n, false, false, false, "far").block).toBe("far");
    expect(tradeGate(long, true, 1_000_000n, false, true, false, "far").block).toBe("far");
    expect(tradeGate(long, false, 6_000_000n, false, true, false, "far").block).toBe("far"); // a flip opens the other side
    expect(tradeGate(long, false, 1_000_000n, false, true, false, "far")).toEqual({ quote: null, block: null });
  });
});
