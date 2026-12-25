/**
 * Launcher discovery: every MarketRecord of OUR launcher program, kept only when the SDK's `findMarketRecord` verdict (`isOurMarket`, v10 r13) says
 * `listable`: canonical cfg, verified, registry legs live, the Core market's identity (all of it read from ONE getAccountInfo(market)), mark live and on
 * the source. A market made straight through Core (no record), a record under a non-canonical cfg, or one whose mark left the feed is never listed.
 */
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import bs58 from "bs58";
import { parseMarket, parseAdapterConfig, deriveOracleAuth, FEED_TYPE, companions } from "@percolator/lean";
import { listFeeds, userLabel, type FeedInfo, type FeedList } from "@/lib/feeds/client";
import { USER_LIMITS } from "./plans";
import { userPriceCheck, oiCapAbove, type PriceCheck } from "../views/user-price";
import type { AddonsContext } from "../context";
import { companionClient } from "../client";
import { cycleConnection } from "../views/batch";
import { sharedRead, LEAN_SLOW_POLL_MS } from "../../poll";

const { launcher: L } = companions;
export const RECORD_MAGIC = bs58.encode(Buffer.from([0x50, 0x4c, 0x4d, 0x52])); // u32 LE 0x524d4c50 at offset 0

export interface LauncherMarketView {
  market: PublicKey; record: PublicKey; creator: PublicKey; marketId: bigint;
  /** record.verified: 0 = created, not activated; 1 = verified (Toly OracleAdapter); 2 = verified (FeedRelay) */
  verifiedLevel: number; verified: boolean;
  status: string; markPrice: bigint; tradeFeeBps: bigint;
  protocolBps: bigint; bufferBps: bigint; creatorBps: bigint;
  oracleClass: number; feedLabel: string; launchSlot: bigint;
  /** the oracle cfg the record pins: Toly OracleAdapter cfg (class 0) or the FeedRelay cfg (class 1) */
  oracleCfg: PublicKey;
  /** set while the market is launched and verified but its Pyth feed is older than the 60 s freshness clause (devnet's sponsored feeds go quiet): shown as waiting, never hidden */
  waiting?: string;
  /** a user token's market (class 0 on a listed PushFeed feed): never "verified", labelled with these */
  user?: FeedInfo;
  /** user markets: the mark is far from its feed, or the feed has no current price */
  priceCheck?: PriceCheck;
  /** user markets: the open interest cap is above what the create form allows for this token */
  oiCapAbove?: boolean;
}

type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
type Rec = ReturnType<typeof L.parseMarketRecord>;
/** what a listed user market carries besides its feed: the feed program it must be on, and its OI cap (POS_SCALE units) */
export interface UserMarket { feed: FeedInfo; program: string; maxOi: bigint }
/**
 * Is this class-0 record a user-token market the keeper serves? The same rules as the keeper (USER_LIMITS): the adapter is bound to the market and reads ONE
 * listed PushFeed feed, no quote leg, no hybrid, no funding, inside the term limits, and the market's oracle authority is that adapter. Anything else is a
 * stranger's market: null. How far the mark is from the feed is not a listing rule: it is checked on every read (userPriceCheck).
 */
export function userMarketFeed(ctx: AddonsContext, rec: Rec, list: FeedList, adapter: Account, market: Account, onUnread?: () => void): UserMarket | null {
  const prog = ctx.lean.deployment.programs.oracleAdapter, core = ctx.lean.deployment.programs.percolator, T = USER_LIMITS;
  if (rec.oracleClass !== 0 || !adapter || !market || !adapter.owner.equals(prog) || !market.owner.equals(core)) return null;
  try {
    const a = parseAdapterConfig(Buffer.from(adapter.data)), m = parseMarket(Buffer.from(market.data));
    const [auth, bump] = deriveOracleAuth(prog, rec.adapterCfg);
    if (!a.market.equals(rec.market) || !a.percolator.equals(core) || a.pdaBump !== bump || a.feedType !== FEED_TYPE.CUSTOM || a.hasQuote || a.hybridAfterHours) return null;
    if (a.feedOwner.toBase58() !== list.program || a.fundingBps !== 0n) return null;
    if (a.maxFeedAge < T.minFeedAge || a.maxFeedAge > T.maxFeedAge || a.maxConfBps < T.minConfBps || a.maxConfBps > T.maxConfBps) return null;
    if (a.ewmaAlphaBps < T.alphaMin || a.ewmaAlphaBps > T.alphaMax || a.ewmaMaxDevBps > T.maxDevBps || a.ewmaAlphaBps * a.ewmaMaxDevBps < m.maxMoveBps * 10_000n) return null;
    if (m.maxMoveBps < T.minMoveBps || m.maxMoveBps > T.maxMoveBps || m.maxStaleness < T.staleMin || m.maxStaleness > T.staleMax) return null;
    if (m.imBps < T.imMinBps || m.mmBps < T.mmMinBps || !m.dex.equals(ctx.lean.deployment.dex) || !m.oracleAuth.equals(auth)) return null;
    const key = a.feed.toBase58(), feed = list.feeds.find((f) => f.feed === key);
    if (!feed && list.unread?.includes(key)) onUnread?.();
    return feed ? { feed, program: list.program, maxOi: m.maxOi } : null;
  } catch { return null; }
}

/** the user-token markets among `records` (market -> its feed). The feed list is asked only when there is a candidate, and a list that cannot be read hides them, never the rest.
 *  `onUnread` hears of a market that would be one of them, but whose feed the list cannot say anything about yet */
export async function userMarketsOf<T extends { rec: Rec }>(ctx: AddonsContext, records: readonly T[], onUnread?: (record: T) => void): Promise<Map<string, T & UserMarket>> {
  const out = new Map<string, T & UserMarket>();
  const cands = records.filter((c) => c.rec.oracleClass === 0 && c.rec.verified === 0);
  if (!cands.length) return out;
  const list = await listFeeds();
  if (!list || !(list.feeds.length || list.unread?.length)) return out;
  const infos = await ctx.conn.getMultipleAccountsInfo(cands.flatMap((c) => [c.rec.adapterCfg, c.rec.market]), "confirmed");
  cands.forEach((c, i) => {
    const user = userMarketFeed(ctx, c.rec, list, infos[2 * i], infos[2 * i + 1], () => onUnread?.(c));
    if (user) out.set(c.rec.market.toBase58(), { ...c, ...user });
  });
  return out;
}

/** launcher lists read while the feed list could not be refreshed: a user market may be missing from them */
const uncheckedLists = new WeakSet<LauncherMarketView[]>();
export const launcherUnchecked = (markets: LauncherMarketView[]): boolean => uncheckedLists.has(markets);

/** every MarketRecord of the launcher program: ONE scan a minute for the launcher list and the Market limits poll together (a send or a manual refresh forces a fresh one) */
export function launcherRecordRows(conn: AddonsContext["conn"], program: PublicKey) {
  return sharedRead(`gpa:launcher:${program.toBase58()}`, LEAN_SLOW_POLL_MS, () => conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: L.MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: RECORD_MAGIC } }] }));
}

type Rows = Awaited<ReturnType<typeof launcherRecordRows>>;
/**
 * The SDK's `findMarketRecord(market)` runs one getProgramAccounts per record layout (3) for EVERY candidate market (dataSize + magic + the market key at offset 40).
 * The list already holds every current-layout record, so that exact scan is answered from `rows` (older layouts have no row here, and the verdict only keeps the
 * record this list found). Any other getProgramAccounts call goes to the network unchanged. Measured on the hosted preview: this was ~40 of the idle page's ~45 getProgramAccounts a minute.
 */
export function answerRecordScansFrom<T extends object>(conn: T, program: PublicKey, rows: Rows): T {
  const own = (filters: unknown): { size: number; market: string } | null => {
    const f = filters as Array<{ dataSize?: number; memcmp?: { offset: number; bytes: string } }> | undefined;
    if (!f || f.length !== 3 || typeof f[0].dataSize !== "number" || f[1].memcmp?.offset !== 0 || f[1].memcmp.bytes !== RECORD_MAGIC || f[2].memcmp?.offset !== 40) return null;
    return { size: f[0].dataSize, market: f[2].memcmp.bytes };
  };
  return new Proxy(conn, {
    get(t, p, r) {
      const v = Reflect.get(t, p, r);
      if (p !== "getProgramAccounts" || typeof v !== "function") return typeof v === "function" ? v.bind(t) : v;
      return (prog: PublicKey, cfg?: { filters?: unknown }, ...rest: unknown[]) => {
        const q = prog instanceof PublicKey && prog.equals(program) ? own(cfg?.filters) : null;
        if (!q) return (v as (...a: unknown[]) => unknown).call(t, prog, cfg, ...rest);
        return Promise.resolve(q.size === L.MARKET_RECORD_SIZE ? rows.filter((r) => r.account.data.length === q.size && new PublicKey((r.account.data as Buffer).subarray(40, 72)).toBase58() === q.market) : []);
      };
    },
  });
}

/** the price account a FeedRelay or OracleAdapter cfg names (same place in both) */
const feedOf = (cfg: Buffer): PublicKey[] => (cfg.length >= 104 ? [new PublicKey(cfg.subarray(72, 104))] : []);
const registryOf = (cfg: Buffer): PublicKey[] => { try { return [L.parseLauncherCfg(cfg).feedRegistry]; } catch { return []; } };
export async function listLauncherMarkets(ctx0: AddonsContext): Promise<LauncherMarketView[]> {
  const l = ctx0.dep.launcher;
  if (!l) return [];
  const cyc = cycleConnection(ctx0.conn, { list: true });
  const rows = await launcherRecordRows(cyc, l.program);
  const ctx: AddonsContext = { ...ctx0, conn: answerRecordScansFrom(cyc, l.program, rows) }; // one batching connection for this read: shared cfg / registry / market reads are made once
  const cands = rows.flatMap((r) => { try { return [{ key: r.pubkey, rec: L.parseMarketRecord(r.account.data as Buffer) }]; } catch { return []; } })
    .filter((c) => c.rec.cfg.equals(l.cfg)); // other cfgs are never ours: skip the 12-arg read for them
  if (!cands.length) return [];
  // everything the SDK reads per market, in as few calls as fit. A failed batch fails the read (retried with backoff), never one request per market
  await cyc.prefetch([SYSVAR_CLOCK_PUBKEY, l.cfg, ...cands.flatMap((c) => [c.key, c.rec.market, c.rec.adapterCfg])]);
  const legs = await Promise.all(cands.map(async (c) => { const a = await cyc.getAccountInfo(c.rec.adapterCfg, "confirmed"); return a ? feedOf(a.data as Buffer) : []; }));
  const lc = await cyc.getAccountInfo(l.cfg, "confirmed");
  await cyc.prefetch([...(lc ? registryOf(lc.data as Buffer) : []), ...legs.flat()]);
  const client = companionClient(ctx);
  const known = new Map<string, string>(Object.entries(ctx.dep.pyth?.feeds ?? {}).map(([sym, f]) => [f.pda.toBase58(), sym]));
  const out: LauncherMarketView[] = [];
  for (const c of cands) {
    let hit;
    try { hit = (await client.findMarketRecord(c.rec.market)).find((h) => h.address.equals(c.key)); } catch { continue; }
    // strictly by isOurMarket(...).listable, with one exception: the freshness clause alone (a quiet feed) keeps the market in the list, marked waiting
    const stale = !!hit && !hit.verdict.listable && hit.verdict.launchedByUs && hit.verdict.verified && /freshness/.test(hit.verdict.why ?? "");
    if (!hit || (!hit.verdict.listable && !stale)) continue;
    const mi = await ctx.conn.getAccountInfo(c.rec.market, "confirmed");
    let m; try { m = parseMarket(mi!.data as Buffer); } catch { continue; }
    let feedLabel = "real funding (FeedRelay)";
    if (c.rec.oracleClass !== 1) {
      const a = await ctx.conn.getAccountInfo(c.rec.adapterCfg, "confirmed");
      const feed = a && a.data.length >= 104 ? new PublicKey(a.data.subarray(72, 104)).toBase58() : null;
      feedLabel = feed ? `${known.get(feed) ?? feed.slice(0, 6) + "…"} price feed` : "price feed not set up";
    }
    const r = hit.record;
    out.push({
      market: r.market, record: c.key, creator: r.creator, marketId: r.marketId, verifiedLevel: r.verified, verified: stale ? false : hit.verdict.verified, ...(stale ? { waiting: "price feed older than 60 s" } : {}),
      status: m.statusName.toLowerCase(), markPrice: m.markPrice, tradeFeeBps: m.tradeFeeBps,
      protocolBps: r.protocolBps, bufferBps: r.bufferBps, creatorBps: 10_000n - r.protocolBps - r.bufferBps,
      oracleClass: r.oracleClass, feedLabel, launchSlot: r.launchSlot, oracleCfg: r.adapterCfg,
    });
  }
  // user-token markets are never verified on chain, so `findMarketRecord` cannot list them: they are listed by their feed (userMarketFeed)
  let unread = false; // a market here is on a feed the list of feeds cannot say anything about yet
  const users = await userMarketsOf(ctx, cands, () => { unread = true; });
  const nowSlot = users.size ? BigInt(await ctx.conn.getSlot("confirmed")) : 0n;
  await cyc.prefetch([...users.values()].map((u) => new PublicKey(u.feed.feed)));
  for (const c of users.values()) {
    const r = c.rec, m = parseMarket((await ctx.conn.getAccountInfo(r.market, "confirmed"))!.data as Buffer);
    const account = await ctx.conn.getAccountInfo(new PublicKey(c.feed.feed), "confirmed");
    out.push({
      priceCheck: userPriceCheck(m.markPrice, account, c.program, nowSlot), oiCapAbove: oiCapAbove(c.maxOi, m.markPrice, c.feed.tier),
      market: r.market, record: c.key, creator: r.creator, marketId: r.marketId, verifiedLevel: 0, verified: false, user: c.feed,
      status: m.statusName.toLowerCase(), markPrice: m.markPrice, tradeFeeBps: m.tradeFeeBps,
      protocolBps: r.protocolBps, bufferBps: r.bufferBps, creatorBps: 10_000n - r.protocolBps - r.bufferBps,
      oracleClass: r.oracleClass, feedLabel: `${userLabel(c.feed.displaySymbol, c.feed.mint, c.feed.flags)} price feed`, launchSlot: r.launchSlot, oracleCfg: r.adapterCfg,
    });
  }
  out.sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
  if (cands.some((c) => c.rec.oracleClass === 0 && c.rec.verified === 0 && !users.has(c.rec.market.toBase58()))) {
    const list = await listFeeds();
    if (!list || list.stale || unread) uncheckedLists.add(out);
  }
  return out;
}
