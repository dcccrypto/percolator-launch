// @vitest-environment node
/** A creator's own money in a market of an earlier dex: the liquidity and the loss buffer are found for them, with and without the move to the new dex. */
import { forgetScans } from "@/lib/engine/scan";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { AdapterOff, ADAPTER_CFG_SIZE, MktOff, MARKET_SIZE, MAGIC, deriveOracleAuth, companions } from "@percolator/lean";
import { readMarketItems, marketName, listIncomplete, feedUnchecked, visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { priceSourceLine } from "@/lib/engine/addons/views/price-source";
import { listLauncherMarkets, launcherUnchecked } from "@/lib/engine/addons/launcher/reads";
import { uncheckedKey } from "@/lib/engine/addons/views/read";
import { openBlockLine, marketWarnings } from "@/lib/engine/addons/views/user-price";
import { tradeGate } from "@/lib/engine/addons/views/quote";
import { TOKEN_TERMS, TOKEN_RELAY } from "@/lib/engine/addons/token-launch/terms";
import { FEED_MAGIC } from "@/lib/feeds/pushfeed";
import { fixtureLimits } from "./limits-fixture";
import { rcCfgBytes, portfolioBytes } from "./rc-bytes";
import { invalidateReads } from "@/lib/engine/poll";
import { resetFeedCache, FEED_SIZE } from "@/lib/feeds/client";
import { withStaleMarkets } from "@/components/lean/app/LeanAppProvider";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { deriveInsPool, INS_POOL_SIZE, MODULE_INS_RECEIPT_SIZE } from "@percolator/lean";
import { readBuffers } from "@/lib/engine/addons/buffer";
import { readLiquidity } from "@/lib/engine/addons/views/lp-withdraw";
import { closedMarketsOf } from "@/lib/engine/addons/views/read";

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
type Wallet = { address: PublicKey; positions: { marketId: string; marketAddress?: string; side: "long"; notional: bigint }[] } | null;
/** left out of every list, as some nodes do; a read by address has them */
let cut: PublicKey[] = [];
const ctx = (findAccount: () => Promise<Wallet> = async () => null) => {
  const get = (a: PublicKey) => info(rows.find((r) => r.key.equals(a)));
  const conn = {
    getAccountInfo: async (a: PublicKey) => get(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get), getSlot: async () => 5_000,
    getProgramAccounts: async (p: PublicKey, o: { filters?: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] } = {}) => rows.filter((r) => !cut.some((x) => x.equals(r.key)) && r.owner.equals(p) && (o.filters ?? []).every((f) =>
      (f.dataSize === undefined || r.data.length === f.dataSize) && (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))))).map((r) => ({ pubkey: r.key, account: info(r)! })),
  };
  const lean = { deployment: { programs: { percolator: P.percolator, oracleAdapter: P.oracleAdapter }, dex: P.dex, quoteMint: P.quote }, getMarkets: async () => [], findAccount };
  return { conn, lean, dep: { feedRelay: P.relay, risk: { program: P.rc }, launcher: { program: P.launcher, cfg: P.cfg } } } as unknown as AddonsContext;
};
const api = vi.fn();
const up = () => api.mockImplementation(async () => new Response(JSON.stringify({ program: P.pushfeed.toBase58(), set: P.set.toBase58(), feeds: [listed] })));
const down = () => api.mockRejectedValue(new Error("ECONNREFUSED"));
/** the list as the markets' creator is shown it: a market that is not open yet is nobody else's business (visibleItems). The creator is not the cfg's liquidity wallet here, so an unlisted market stays hidden */
const items = async () => { invalidateReads(); return visibleItems(await readMarketItems(ctx(), null), P.creator); };
beforeEach(() => { rows = []; cut = []; forgetScans(); resetFeedCache(); api.mockReset(); up(); vi.stubGlobal("fetch", api); });
afterEach(() => vi.unstubAllGlobals());


/** the same chain seen by the app after the markets moved: another dex and another launcher config, same programs (what the switch of 25 Dec did) */
const moved = (c: AddonsContext): AddonsContext => ({ ...c, lean: { ...c.lean, deployment: { ...c.lean.deployment, dex: k() } }, dep: { ...c.dep, launcher: { program: P.launcher, cfg: k() } } }) as unknown as AddonsContext;
it("CREATOR LIQUIDITY: listed for its owner before the move; after it?", async () => {
  const w = world({ riskCfg: true, lp: true }), rc = RC.deriveRiskCfg(P.rc, w.market, P.creator)[0];
  const see = async (c: AddonsContext) => { invalidateReads(); forgetScans(); const all = await readMarketItems(c, P.lpAuth), v = visibleItems(all, P.lpAuth); return { shown: v.filter((x) => x.address.equals(w.market) && x.lpAuth?.equals(P.lpAuth)).length, closed: closedMarketsOf(all).filter((x) => x.market.equals(w.market)).length }; };
  const before = await see(ctx()), after = await see(moved(ctx()));
  const direct = await readLiquidity(moved(ctx()), { cfgAddress: rc, wallet: P.lpAuth }).then(() => "read", (e) => String(e.message));
  console.log("LIQUIDITY", { before, after, direct });
  expect(before).toEqual({ shown: 1, closed: 0 }); // control
  expect(after.shown + after.closed).toBe(1);
});
it("LOSS BUFFER: found for its owner before the move; after it?", async () => {
  const w = world({}), module = k(), owner = k(), pool = deriveInsPool(module, w.market, 1500n, 150n, 1)[0], N = 100_000_000n;
  const p = Buffer.alloc(INS_POOL_SIZE); p.writeUInt32LE(MAGIC.INS_POOL, 0); p[5] = 1; u64(p, 8, 1500n); u64(p, 16, N); P.percolator.toBuffer().copy(p, 24); P.dex.toBuffer().copy(p, 56); w.market.toBuffer().copy(p, 88); u64(p, 152, 150n); u64(p, 160, 1n);
  add(module, p, pool);
  const r = Buffer.alloc(MODULE_INS_RECEIPT_SIZE); r.writeUInt32LE(MAGIC.INS_RECEIPT, 0); u64(r, 8, N); pool.toBuffer().copy(r, 16); owner.toBuffer().copy(r, 48); add(module, r);
  const m = rows.find((x) => x.key.equals(w.market))!.data; u64(m, (MktOff as Record<string, number>).buffer!, N); pool.toBuffer().copy(m, (MktOff as Record<string, number>).bufferAuth!);
  const clock = Buffer.alloc(40); u64(clock, 0, 5_000n); rows.push({ key: SYSVAR_CLOCK_PUBKEY, owner: k(), data: clock });
  const give = (c: AddonsContext) => { (c.lean.deployment.programs as unknown as Record<string, PublicKey>).insuranceModule = module; return c; };
  const a = ctx(), before = await readBuffers(give(a), owner), b = give(moved(ctx())), after = await readBuffers(b, owner);
  console.log("BUFFER", { before: before.map((s) => String(s.worth)), after: after.map((s) => String(s.worth)) });
  expect(before.map((s) => s.worth)).toEqual([N]); // control
  expect(after).toHaveLength(1);
});
