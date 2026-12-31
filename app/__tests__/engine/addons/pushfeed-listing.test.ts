// @vitest-environment node
/** User-token markets in the market lists: listed by their feed (never by record.verified), with and without the feed API; a stranger's class-0 market stays hidden. */
import { forgetScans } from "@/lib/engine/scan";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { AdapterOff, ADAPTER_CFG_SIZE, MktOff, MARKET_SIZE, MAGIC, deriveOracleAuth, companions } from "@percolator/lean";
import { readMarketItems, marketName, listIncomplete, feedUnchecked, visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { asideKey, asideOf } from "@/lib/engine/addons/views/read";
import { tokenPxText, tokenQtyText, tokensPer } from "@/lib/engine/per-token";
import { lookOnly } from "@/lib/engine/first-look";
import { readThere } from "@/components/lean/app/trade/page";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { priceSourceLine } from "@/lib/engine/addons/views/price-source";
import { uncheckedKey } from "@/lib/engine/addons/views/read";
import { HELD_BLOCK_LINE, OLD_PRICE_LINE, openBlockLine, marketWarnings } from "@/lib/engine/addons/views/user-price";
import { tradeGate } from "@/lib/engine/addons/views/quote";
import { TOKEN_TERMS, TOKEN_RELAY } from "@/lib/engine/addons/token-launch/terms";
import { FEED_MAGIC } from "@/lib/feeds/pushfeed";
import { fixtureLimits } from "./limits-fixture";
import { rcCfgBytes, portfolioBytes } from "./rc-bytes";
import { invalidateReads } from "@/lib/engine/poll";
import { resetFeedCache, FEED_SIZE } from "@/lib/feeds/client";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import type { AddonsContext } from "@/lib/engine/addons/context";

/** what the wallet's seats are read as; unset = the real read of the chain above, which has none */
const seatsAre = vi.hoisted(() => ({ read: null as null | (() => Promise<Map<string, unknown>>) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => { const real = await o<typeof import("@/lib/engine/addons/seat/read")>(); return { ...real, readSeats: (...a: Parameters<typeof real.readSeats>) => (seatsAre.read ? seatsAre.read() : real.readSeats(...a)) }; });

const { launcher: L, riskController: RC, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), oracleAdapter: k(), dex: k(), launcher: k(), cfg: k(), creator: k(), lpAuth: k(), pushfeed: k(), relay: k(), registrar: k(), set: k(), rc: k(), quote: k() };
const mint = k().toBase58(), feedKey = k();
const listed = { feed: feedKey.toBase58(), mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: ["copycat"] };

type Row = { key: PublicKey; owner: PublicKey; data: Buffer };
let rows: Row[] = [];
const add = (owner: PublicKey, data: Buffer, key = k()) => { rows.push({ key, owner, data }); return key; };
const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);
interface Terms { verified?: number; feed?: PublicKey; maxMove?: bigint; staleness?: bigint; auth?: PublicKey; lastSlot?: bigint; riskCfg?: boolean; marketOwner?: PublicKey; dex?: PublicKey;
  /** the relay cfg of a user market */ sourceType?: number; mode?: number; halt?: boolean; set?: PublicKey; feedOwner?: PublicKey; boundTo?: PublicKey; relayOwner?: PublicKey;
  mark?: bigint; price?: bigint; limPrice?: bigint; capUsd?: bigint; priceSlot?: bigint; paused?: boolean; noFeed?: boolean; feedAccountOwner?: PublicKey; im?: bigint; mm?: bigint; oiLong?: bigint; oiShort?: bigint; lp?: boolean; fee?: bigint; liqFee?: bigint; minMm?: bigint }
/** the PushFeed account the relay reads, at the offsets of the SDK's pushfeed parseFeed: price @8, publish slot @24, paused @37, set @40, limited price @512, cap @528 (the chain is at slot 5000) */
const feedAccount = (o: Terms) => {
  const b = Buffer.alloc(FEED_SIZE), price = o.price ?? 23_000_000n; b.write(FEED_MAGIC, 0); b.write("PFDA", 32); P.set.toBuffer().copy(b, 40);
  u64(b, 8, price); u64(b, 24, o.priceSlot ?? 4_990n); b[37] = o.paused ? 1 : 0; u64(b, 512, o.limPrice ?? price); u64(b, 528, o.capUsd ?? 25_000_000_000n);
  return b;
};
/** a FeedRelay cfg at the offsets of the SDK's parseRelayCfg (it has no builder for the account): by default a relay on one of our token feeds */
const relayCfg = (o: Terms, market: PublicKey, feed: PublicKey) => {
  const b = Buffer.alloc(F.RELAY_CFG_SIZE); b.writeUInt32LE(0x594c5246, 0); b[4] = F.RELAY_VERSION; b[5] = o.sourceType ?? F.SOURCE_PUSH; b[6] = o.mode ?? TOKEN_RELAY.mode; b[7] = o.halt ? 1 : 0;
  for (const [at, key] of [[8, P.percolator], [72, feed], [104, o.feedOwner ?? P.pushfeed], [136, o.set ?? P.set], [168, P.registrar], [232, o.boundTo ?? market]] as const) key.toBuffer().copy(b, at);
  u64(b, 200, TOKEN_RELAY.maxSourceAge); u64(b, 208, TOKEN_RELAY.maxConfBps); u64(b, 304, TOKEN_RELAY.multBps); u64(b, 312, TOKEN_RELAY.minFundDt);
  return b;
};
/** one launcher record with its market and oracle cfg. By default a healthy user market (record on a FeedRelay); `verified` = one of our majors (class 0, OracleAdapter cfg) */
const world = (o: Terms = {}) => {
  const market = k(), cfg = k(), major = !!o.verified, feed = o.feed ?? feedKey;
  const auth = o.auth ?? (major ? deriveOracleAuth(P.oracleAdapter, cfg)[0] : F.deriveRelayPda(P.relay, cfg)[0]);
  const m = Buffer.alloc(MARKET_SIZE); m.writeUInt32LE(MAGIC.MARKET, MktOff.magic); (o.dex ?? P.dex).toBuffer().copy(m, MktOff.dex); auth.toBuffer().copy(m, MktOff.oracleAuth);
  u64(m, MktOff.markPrice, o.mark ?? 23_000_000n); u64(m, MktOff.maxOi, 100_000_000n); u64(m, MktOff.lastOracleSlot, o.lastSlot ?? 4_900n); u64(m, MktOff.maxStaleness, o.staleness ?? TOKEN_TERMS.maxStaleness); u64(m, MktOff.maxMoveBps, o.maxMove ?? TOKEN_TERMS.maxMoveBps);
  u64(m, MktOff.imBps, o.im ?? TOKEN_TERMS.imBps); u64(m, MktOff.mmBps, o.mm ?? TOKEN_TERMS.mmBps); u64(m, MktOff.tradeFeeBps, o.fee ?? TOKEN_TERMS.tradeFeeBps); u64(m, MktOff.liqFeeBps, o.liqFee ?? TOKEN_TERMS.liqFeeBps); u64(m, MktOff.minMm, o.minMm ?? TOKEN_TERMS.minMm); u64(m, MktOff.oiLong, o.oiLong ?? 0n); u64(m, MktOff.oiShort, o.oiShort ?? 0n);
  u64(m, MktOff.marketId, 1n); // the number the pool's cfg names (rcCfgBytes)
  add(o.marketOwner ?? P.percolator, m, market);
  if (major) {
    const a = Buffer.alloc(ADAPTER_CFG_SIZE); a.writeUInt32LE(MAGIC.ADAPTER, AdapterOff.magic); P.percolator.toBuffer().copy(a, AdapterOff.percProg); market.toBuffer().copy(a, AdapterOff.market); a[AdapterOff.pdaBump] = deriveOracleAuth(P.oracleAdapter, cfg)[1];
    feed.toBuffer().copy(a, AdapterOff.feedAccount); P.pushfeed.toBuffer().copy(a, AdapterOff.feedOwner);
    add(P.oracleAdapter, a, cfg);
  } else add(o.relayOwner ?? P.relay, relayCfg(o, market, feed), cfg);
  if (!o.noFeed && !rows.some((x) => x.key.equals(feed))) add(o.feedAccountOwner ?? P.pushfeed, feedAccount(o), feed);
  const r = Buffer.alloc(L.MARKET_RECORD_SIZE); r.writeUInt32LE(0x524d4c50, 0); r[5] = o.verified ?? 0; r[6] = major ? L.ORACLE_CLASS.oracleAdapter : L.ORACLE_CLASS.feedRelay;
  P.cfg.toBuffer().copy(r, 8); market.toBuffer().copy(r, 40); P.creator.toBuffer().copy(r, 72); cfg.toBuffer().copy(r, 176);
  const record = add(P.launcher, r);
  if (o.riskCfg) {
    const lp = k(), c = rcCfgBytes({ percolator: P.percolator, dex: P.dex, market, lpPortfolio: lp, lpAuth: P.lpAuth });
    if (o.lp) { // the LP's portfolio and non-zero dials, so the limits read (and with it the taker record) works
      add(P.percolator, portfolioBytes({ dex: P.dex, owner: P.creator }), lp);
      for (const [at, v] of [[240, 10_000n], [248, 5_000n], [256, 200n], [264, 20n], [272, 200n], [280, 2000n], [288, 5_000_000_000n], [296, 20_000_000_000n], [304, 100_000_000_000n], [312, 500n], [320, 1000n], [328, 2000n], [336, 12n], [344, 500n], [360, 200n], [368, 100n], [424, 216_000n], [432, 200_000_000n], [456, 500n]] as const) u64(c, at, v);
    }
    add(P.rc, c, RC.deriveRiskCfg(P.rc, market, P.creator)[0]);
  }
  return { market, record, cfg };
};
const info = (r?: Row) => (r ? { data: r.data, owner: r.owner, executable: false, lamports: 1 } : null);
/** left out of every list, as some nodes do; a read by address has them */
let cut: PublicKey[] = [];
const ctx = () => {
  const get = (a: PublicKey) => info(rows.find((r) => r.key.equals(a)));
  const conn = {
    getAccountInfo: async (a: PublicKey) => get(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get), getSlot: async () => 5_000,
    getProgramAccounts: async (p: PublicKey, o: { filters?: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] } = {}) => rows.filter((r) => !cut.some((x) => x.equals(r.key)) && r.owner.equals(p) && (o.filters ?? []).every((f) =>
      (f.dataSize === undefined || r.data.length === f.dataSize) && (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))))).map((r) => ({ pubkey: r.key, account: info(r)! })),
  };
  const lean = { deployment: { programs: { percolator: P.percolator, oracleAdapter: P.oracleAdapter }, dex: P.dex, quoteMint: P.quote }, getMarkets: async () => [] };
  return { conn, lean, dep: { feedRelay: P.relay, risk: { program: P.rc }, launcher: { program: P.launcher, cfg: P.cfg } } } as unknown as AddonsContext;
};
const api = vi.fn();
const up = () => api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [listed] })));
const down = () => api.mockRejectedValue(new Error("ECONNREFUSED"));
/** the list as the markets' creator is shown it: a market that is not open yet is nobody else's business (visibleItems). The creator is not the cfg's liquidity wallet here, so an unlisted market stays hidden */
const items = async () => { invalidateReads(); return visibleItems(await readMarketItems(ctx(), null), P.creator); };
beforeEach(() => { rows = []; cut = []; seatsAre.read = null; forgetScans(); resetFeedCache(); api.mockReset(); up(); vi.stubGlobal("fetch", api); });
afterEach(() => vi.unstubAllGlobals());

describe("market list", () => {
  it("a record under somebody else's launcher config is no market of ours, activated or on a token's feed", async () => {
    for (const o of [{ verified: 1 }, {}]) {
      rows = []; const w = world(o); expect(await items()).toHaveLength(1);
      k().toBuffer().copy(rows.find((x) => x.key.equals(w.record))!.data, 8); // the config a record names
      forgetScans(); expect(await items()).toEqual([]); // not even its creator is shown it
    }
  });
  it.each<[string, Terms]>([["a 0.11% trading fee", { fee: 11n }], ["a 10% trading fee", { fee: 1_000n }], ["a liquidation that takes 99%", { liqFee: 9_900n }], ["a huge smallest margin", { minMm: 1_000_000_000n }], ["an early liquidation", { mm: 1_001n }]])(
    "a market made without this app that costs its traders more than ours is not listed: %s", async (_what, o) => { world(o); expect(await items()).toEqual([]); rows = []; world(); expect(await items()).toHaveLength(1); });
  it("a user market is listed with its token, flags, mint in the name, creator and record, though never verified", async () => {
    const w = world();
    const [it0] = await items();
    expect(it0).toMatchObject({ displaySymbol: "1MBONK", mint, tier: "thin", flags: ["copycat"], smoothed: true, unitExp: -12 });
    expect(it0.relayCfg?.equals(w.cfg)).toBe(true);
    expect(it0.creator?.equals(P.creator)).toBe(true);
    expect(it0.record?.equals(w.record)).toBe(true);
    expect(it0.trading?.stage).toBe("no-risk"); // the creator can enable trading on it
    expect(marketName(it0, [it0])).toBe(`BONK (${mint.slice(0, 4)})`);
    expect(priceSourceLine(it0)).toMatch(/PushFeed/);
    expect(isMarketStale(it0)).toBe(false);
    invalidateReads(); const all = await readMarketItems(ctx(), null);
    expect([visibleItems(all, null), visibleItems(all, k())]).toEqual([[], []]); // not open yet: the creator's only
  });
  it("a list with accounts cut out: the market keeps its price and its pool, on the first look too, and stays listed", async () => {
    const w = world({ riskCfg: true, lp: true }), rc = RC.deriveRiskCfg(P.rc, w.market, P.creator)[0], whole = (await items())[0];
    expect(whole.riskCfg?.equals(rc)).toBe(true); expect(whole.relayCfg?.equals(w.cfg)).toBe(true);
    const shown = (x: MarketItem) => [x.address, x.relayCfg, x.riskCfg, x.record].map(String).concat(String(x.trading?.stage), String(x.markPrice), String(x.limits?.capacityNotional));
    forgetScans(); cut = [w.cfg, rc]; // never seen in this page
    expect((await items()).map(shown)).toEqual([shown(whole)]);
    cut = [w.cfg, rc, w.record]; // and the record too, which was seen
    expect((await items()).map(shown)).toEqual([shown(whole)]);
    // closed for real: gone
    rows = rows.filter((r) => !r.key.equals(w.record) && !r.key.equals(w.cfg) && !r.key.equals(rc)); expect(await items()).toEqual([]);
  });
  it("its price age comes from the market: older than maxStaleness is paused", async () => {
    world({ lastSlot: 3_000n, staleness: F.USER_MARKET.minStaleness });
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
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [{ ...listed, flags: [] }] })));
    const major = world({ verified: 1 }), user = world();
    const c = ctx(); (c.lean as unknown as { getMarkets: () => Promise<unknown[]> }).getMarkets = async () => [{ address: major.market, symbol: "BONK-PERP" }];
    invalidateReads(); const all = await readMarketItems(c, null);
    expect(all.find((x) => x.address.equals(user.market))).toMatchObject({ asset: `BONK (${mint.slice(0, 4)})`, label: `BONK (${mint.slice(0, 4)})` });
    expect(all.find((x) => x.address.equals(major.market))?.asset).toBe("BONK"); expect(all.find((x) => x.address.equals(major.market))).not.toHaveProperty("unitGuess"); // one of ours counts one token, and that is no guess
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
  it("a stranger's class-0 (OracleAdapter) record that is not activated stays hidden, even on a listed feed", async () => {
    world({ riskCfg: true });
    rows.find((r) => r.owner.equals(P.launcher))!.data[6] = L.ORACLE_CLASS.oracleAdapter;
    expect(await items()).toEqual([]);
  });
  it.each<[string, Terms]>([
    ["a price move above the user market's", { maxMove: F.USER_MARKET.maxMoveBps + 1n }], ["another oracle authority", { auth: k() }],
    ["a relay owned by another program", { relayOwner: k() }], ["a market owned by another program", { marketOwner: k() }], ["a relay bound to another market", { boundTo: k() }],
    ["a feed owned by another program", { feedOwner: k() }], ["a feed of another pusher set", { set: k() }], ["a relay that does not drive the market", { mode: 0 }],
    ["another matcher", { dex: k() }], ["a relay source other than PushFeed", { sourceType: F.SOURCE_PYTH_V2 }],
  ])("a market on a listed feed with %s is not listed", async (_n, terms) => {
    world({ ...terms, riskCfg: true });
    expect(await items()).toEqual([]);
  });
});

describe("a market that is on no list keeps its token and its unit (ux-eyes: PENGU at $3.27, a thousand times too high)", () => {
  /** every way a market is read, and what one token costs there: 23.00 a unit of a million tokens */
  const text = (x: MarketItem) => [tokenPxText(x.markPrice, tokensPer(x)), tokenQtyText(1_000_000n, tokensPer(x)), x.unitExp, x.mint];
  const right = ["$0.0\u208423", "1,000,000", -12, mint];
  const all = async () => { invalidateReads(); return readMarketItems(ctx(), null); };
  it.each<[string, Terms]>([
    ["listed", {}], ["listed, with its pool", { riskCfg: true, lp: true }], ["one that costs its traders more", { fee: 11n, riskCfg: true }], ["another price move", { maxMove: F.USER_MARKET.maxMoveBps + 1n, riskCfg: true }],
    ["paused", { lastSlot: 3_000n, staleness: F.USER_MARKET.minStaleness }], ["a paused feed", { paused: true, riskCfg: true }],
  ])("%s", async (_n, o) => { world(o); const read = await all(); expect(read).toHaveLength(1); expect(text(read[0])).toEqual(right); });
  it("ended", async () => { const w = world({ riskCfg: true }); rows.find((r) => r.key.equals(w.market))!.data[MktOff.status] = 1; expect(text((await all())[0])).toEqual(right); });
  it("on a feed that no list names the unit is read from the feed itself; where that cannot be read there is a dash, never a guess", async () => {
    const feed = k(); world({ feed, riskCfg: true, fee: 11n }); rows.find((r) => r.key.equals(feed))!.data.writeInt8(-12, 38);
    expect(text((await all())[0]).slice(0, 3)).toEqual(right.slice(0, 3));
    rows = rows.filter((r) => !r.key.equals(feed)); forgetScans();
    expect(text((await all())[0]).slice(0, 3)).toEqual(["–", "–", null]);
  });
  it("a node that left out the market's price relay: the usual unit stands there as a guess, and says so; one that was read says nothing. Every market carries the time its read began", async () => {
    const feed = k(), w = world({ feed, riskCfg: true, fee: 11n }), t0 = Date.now(); rows.find((r) => r.key.equals(feed))!.data.writeInt8(-12, 38); const [read] = await all(); expect(read).toMatchObject({ unitExp: -12 }); expect(read).not.toHaveProperty("unitGuess"); expect(read!.readAt).toBeGreaterThanOrEqual(t0); expect(read!.readAt).toBeLessThanOrEqual(Date.now());
    cut = [w.cfg]; forgetScans(); expect((await all())[0]).toMatchObject({ unitExp: -6, unitGuess: true }); // known-names.ts never remembers that one
    rows = []; cut = []; forgetScans(); world({ riskCfg: true }); expect((await all()).map((x) => "unitGuess" in x)).toEqual([false]); // a listed feed
  });
  it("its address finds it, with the same figures, for everybody: on the list, on a copy of it and on the first look, which says nothing about a wallet", async () => {
    const w = world({ riskCfg: true, fee: 11n }), at = w.market.toBase58(), shown = visibleItems(await all(), null);
    expect(shown).toEqual([]); expect(asideOf(shown, at)?.unlisted).toBe(true); expect(asideKey(shown)).toContain(at);
    for (const list of [shown, withStaleMarkets(shown), lookOnly(shown)]) expect(text(asideOf(list, at)!)).toEqual(right);
    expect(asideOf(lookOnly(shown), at)).toMatchObject({ position: null, walletUnknown: true });
    expect([asideOf(lookOnly(shown), at)!.readAt, asideOf(lookOnly(shown, 7), at)!.readAt, lookOnly([asideOf(shown, at)!], 7)[0]!.readAt]).toEqual([asideOf(shown, at)!.readAt, 7, 7]); // a file's list is as old as the file
    expect(asideOf(shown, k().toBase58())).toBeUndefined();
    expect(openBlockLine(asideOf(shown, at)!)).toBeTruthy(); // it only closes
  });
  it("an address on no list is answered at once: nothing there, a market of this exchange, or one of another that no page of this app reads", async () => {
    const now = world().market.toBase58(), was = world({ dex: k() }).market.toBase58();
    expect(await Promise.all([k().toBase58(), feedKey.toBase58(), now, was].map((x) => readThere(ctx(), x)))).toEqual(["nothing", "nothing", "new", "nothing"]);
  });
});

describe("a mark against its feed", () => {
  const one = async () => (await items())[0];
  const farLine = RC.REFUSAL_TEXT.far;
  // the price update in front of an order moves the mark by at most maxMoveBps ONCE, however long ago the last one was (SDK core2 oracle priceBounds);
  // an opening is then refused when the mark is still more than min(spread, 0.3 %) from the feed's price
  it.each<[string, Terms]>([
    ["5x the feed", { mark: 115_000_000n }], ["a fifth of the feed", { mark: 4_600_000n }], ["too far above for one update", { mark: 23_300_000n }], ["too far below for one update", { mark: 22_700_000n }],
  ])("a mark %s is listed, marked far, and cannot be opened", async (_n, terms) => {
    world(terms);
    const it0 = await one();
    expect(it0.priceCheck).toBe("far");
    expect(openBlockLine(it0)).toBe(farLine);
    expect(marketWarnings(it0)).toContain("price is catching up");
  });
  it("a feed whose followed price is still behind what the pushers agree on is far too", async () => {
    world({ price: 115_000_000n, limPrice: 23_000_000n });
    const it0 = await one();
    expect([it0.priceCheck, openBlockLine(it0), marketWarnings(it0)]).toEqual(["far", farLine, ["price is catching up"]]);
  });
  it("a mark that one update brings within the gap is normal", async () => {
    for (const mark of [23_250_000n, 22_750_000n, 23_000_000n]) {
      rows = []; world({ mark });
      const it0 = await one();
      expect([it0.priceCheck, openBlockLine(it0)]).toEqual([undefined, null]);
    }
  });
  it("it comes back by itself when the gap closes", async () => {
    world({ price: 115_000_000n, limPrice: 23_000_000n });
    expect((await one()).priceCheck).toBe("far");
    rows.find((r) => r.key.equals(feedKey))!.data = feedAccount({});
    expect((await one()).priceCheck).toBeUndefined();
  });
  it.each<[string, Terms, "no-price" | "old" | "halted"]>([
    ["no price yet", { price: 0n }, "no-price"], ["a price 101 slots old", { priceSlot: 4_899n }, "old"], ["a paused feed", { paused: true }, "halted"], ["a halted relay", { halt: true }, "halted"],
    ["no feed account", { noFeed: true }, "no-price"], ["a feed account of another program", { feedAccountOwner: k() }, "no-price"],
  ])("a feed with %s: no opening", async (_n, terms, check) => {
    world(terms);
    const it0 = await one();
    expect(it0.priceCheck).toBe(check);
    // an old price: a close may have to wait as well (a drained pool sets none), so it does not say "you can close"
    expect(openBlockLine(it0)).toBe(check === "old" ? OLD_PRICE_LINE : RC.REFUSAL_TEXT[check]); expect(OLD_PRICE_LINE).toMatch(/If no price comes soon, ask again/);
  });
  it("a price 100 slots old is current", async () => {
    world({ priceSlot: 4_900n });
    expect((await one()).priceCheck).toBeUndefined();
  });
});

// the programs hold a user market to these terms when its relay is made (FeedRelay 982, 983), so the list does not check them again
describe("the terms of a user market", () => {
  it.each<[string, Terms]>([
    ["a price that never moves", { maxMove: 0n }], ["a move under the user market's", { maxMove: F.USER_MARKET.maxMoveBps - 1n }],
  ])("a market with %s is not listed", async (_n, terms) => {
    world({ ...terms, riskCfg: true });
    expect(await items()).toEqual([]);
  });
  it.each<[string, Terms]>([
    ["the lowest bounds", { im: F.USER_MARKET.minImBps, mm: F.USER_MARKET.minMmBps, staleness: F.USER_MARKET.minStaleness }],
    ["the highest staleness", { staleness: F.USER_MARKET.maxStaleness }],
    ["the create form's own terms", {}],
  ])("a market at %s is listed", async (_n, terms) => {
    world(terms);
    expect((await items()).map((i) => i.unlisted)).toEqual([undefined]);
  });
  it.each(["oiLong", "oiShort"] as const)("open interest over the token's cap (%s): listed, full, no opening", async (side) => {
    const capUsd = 2_500_000_000n; // $2,500 at $23
    world({ capUsd, [side]: 108_695_653n });
    const it0 = (await items())[0];
    expect([it0.priceCheck, openBlockLine(it0), marketWarnings(it0), it0.tokenPrice?.capUsd]).toEqual(["cap", RC.REFUSAL_TEXT.cap, ["full"], capUsd]);
    rows = []; world({ capUsd, [side]: 108_695_652n });
    expect((await items())[0].priceCheck).toBeUndefined();
  });
});

describe("a failed wallet read never hides a market as not yours", () => {
  const read = async () => { invalidateReads(); const owner = P.pushfeed; return visibleItems(await readMarketItems(ctx(), owner), owner); };
  it("the seat cannot be read: the unlisted market is said as unchecked", async () => {
    const w = world({ feed: k(), riskCfg: true }); seatsAre.read = async () => { throw new Error("429 Too Many Requests"); };
    const list = await read();
    expect(list).toEqual([]);
    expect(feedUnchecked(list, w.market.toBase58())).toBe(true);
    expect(feedUnchecked(withStaleMarkets(list), w.market.toBase58())).toBe(true); // the provider's copy keeps it
    expect(uncheckedKey(list)).toBe(w.market.toBase58());
  });
  it("a wallet known to have no seat, or none connected: hidden, and nothing is unchecked", async () => {
    const w = world({ feed: k(), riskCfg: true, lp: true });
    for (const list of [await read(), await items()]) {
      expect(list).toEqual([]);
      expect(feedUnchecked(list, w.market.toBase58())).toBe(false);
    }
  });
  it("a position in the wallet's seat on it: shown, and no more can be opened", async () => {
    const w = world({ feed: k(), riskCfg: true }), rc = RC.deriveRiskCfg(P.rc, w.market, P.creator)[0].toBase58();
    seatsAre.read = async () => new Map([[rc, { seat: { portfolio: k() }, account: { positions: [{ side: "long", notional: 1n }] } }]]);
    const list = await read();
    expect(list.map((x) => x.address.toBase58())).toEqual([w.market.toBase58()]);
    expect(openBlockLine(list[0])).toMatch(/not listed.*Opening is paused/);
  });
});

describe("an older copy of the feed list", () => {
  it("a market whose feed is not in it could not be checked; one that is stays listed", async () => {
    const old = world();
    expect(await items()).toHaveLength(1);
    const fresh = world({ feed: k() }); // its feed was made after the copy
    vi.useFakeTimers({ now: Date.now() + 60_000 }); down();
    try {
      const list = await items();
      expect(list.map((i) => i.address.toBase58())).toEqual([old.market.toBase58()]);
      expect([fresh.market, P.creator, old.market].map((x) => feedUnchecked(list, x.toBase58()))).toEqual([true, true, false]);
    } finally { vi.useRealTimers(); }
    resetFeedCache(); up();
    expect(feedUnchecked(await items(), P.creator.toBase58())).toBe(false);
  });
});

describe("a feed the server cannot say anything about yet", () => {
  it("only the market on that feed, and its creator, could not be checked; one on a feed nobody knows is simply not listed", async () => {
    const old = world(), feed = k(), waiting = world({ feed }), stranger = world({ feed: k() });
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [listed], unread: [feed.toBase58()] })));
    const list = await items();
    expect(list.map((i) => i.address.toBase58())).toEqual([old.market.toBase58()]);
    expect([waiting.market, P.creator, stranger.market, old.market].map((x) => feedUnchecked(list, x.toBase58()))).toEqual([true, true, false, false]);
  });
  it("also when no feed at all is explained", async () => {
    const feed = k(), waiting = world({ feed });
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [], unread: [feed.toBase58()] })));
    expect(feedUnchecked(await items(), waiting.market.toBase58())).toBe(true);
  });
});

describe("opening is held, exits are not", () => {
  const flat = { ...fixtureLimits, taker: { signed: 0n, recSigned: 0n } }, long = { ...fixtureLimits, taker: { signed: 5_000_000n, recSigned: 5_000_000n } };
  it("a feed that we let in by name: its market says so, and opens like any other", async () => {
    world(); api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [{ ...listed, oneOwner: true }] }))); resetFeedCache(); forgetScans(); const [it0] = await items(); expect([it0.oneOwner, it0.held, openBlockLine(it0), marketWarnings(it0)]).toEqual([true, undefined, null, []]);
  });
  it("a feed whose pool one owner can empty: its market stays on the list, opens nothing, and closes as ever", async () => {
    world(); const [fine] = await items(); expect([fine.held, openBlockLine(fine)]).toEqual([undefined, null]);
    api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [{ ...listed, held: true }] }))); resetFeedCache(); forgetScans();
    const [it0] = await items(), line = openBlockLine(it0);
    expect([it0.held, line, marketWarnings(it0), it0.unlisted]).toEqual([true, HELD_BLOCK_LINE, ["few owners may hold its pool"], undefined]); expect(line).toMatch(/You can close/);
    expect(tradeGate(long, false, 1_000_000n, false, true, false, line).block).toBeNull(); expect(tradeGate(long, true, 1_000_000n, false, true, false, line).block).toBe(line);
  });
  it("blocks an order that opens or grows, with the reason; a reduction goes", () => {
    expect(tradeGate(flat, true, 1_000_000n, false, false, false, "far").block).toBe("far");
    expect(tradeGate(long, true, 1_000_000n, false, true, false, "far").block).toBe("far");
    expect(tradeGate(long, false, 6_000_000n, false, true, false, "far").block).toBe("far"); // a flip opens the other side
    expect(tradeGate(long, false, 1_000_000n, false, true, false, "far")).toEqual({ quote: null, block: null });
  });
});
