/**
 * Launcher discovery: every MarketRecord of OUR launcher program, kept only when the SDK's `findMarketRecord` verdict (`isOurMarket`, v10 r13) says
 * `listable`: canonical cfg, verified, registry legs live, the Core market's identity (all of it read from ONE getAccountInfo(market)), mark live and on
 * the source. A market made straight through Core (no record), a record under a non-canonical cfg, or one whose mark left the feed is never listed.
 */
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { parseMarket, parseAdapterConfig, deriveOracleAuth, FEED_TYPE, companions } from "@percolator/lean";
import { listFeeds, userLabel, type FeedInfo, type FeedList } from "@/lib/feeds/client";
import { USER_ADAPTER, USER_MAX_MOVE_BPS, USER_MIN_STALENESS } from "./plans";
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
  protocolBps: bigint; bufferBps: bigint; lpBps: bigint; creatorBps: bigint;
  oracleClass: number; feedLabel: string; launchSlot: bigint;
  /** the oracle cfg the record pins: Toly OracleAdapter cfg (class 0) or the FeedRelay cfg (class 1) */
  oracleCfg: PublicKey;
  /** set while the market is launched and verified but its Pyth feed is older than the 60 s freshness clause (devnet's sponsored feeds go quiet): shown as waiting, never hidden */
  waiting?: string;
  /** a user token's market (class 0 on a listed PushFeed feed): never "verified", labelled with these */
  user?: FeedInfo;
}

type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
type Rec = ReturnType<typeof L.parseMarketRecord>;
/**
 * Is this class-0 record a user-token market the keeper serves? The same rules as the keeper (DESIGN "Keeper"): the adapter is bound to the market and reads ONE
 * listed PushFeed feed, no hybrid, smoothed, inside the term limits, and the market's oracle authority is that adapter. Anything else is a stranger's market: null.
 */
export function userMarketFeed(ctx: AddonsContext, rec: Rec, list: FeedList, adapter: Account, market: Account): FeedInfo | null {
  const prog = ctx.lean.deployment.programs.oracleAdapter, core = ctx.lean.deployment.programs.percolator;
  if (rec.oracleClass !== 0 || !adapter || !market || !adapter.owner.equals(prog) || !market.owner.equals(core)) return null;
  try {
    const a = parseAdapterConfig(Buffer.from(adapter.data)), m = parseMarket(Buffer.from(market.data));
    if (!a.market.equals(rec.market) || !a.percolator.equals(core) || a.feedType !== FEED_TYPE.CUSTOM || a.hasQuote || a.hybridAfterHours) return null;
    if (a.feedOwner.toBase58() !== list.program || a.maxFeedAge > USER_ADAPTER.maxFeedAge || a.maxConfBps > 200n || a.fundingBpsPerStep !== 0n) return null;
    if (a.ewmaAlphaBps < 5000n || a.ewmaAlphaBps > 10_000n || a.ewmaAlphaBps * a.ewmaMaxDevBps < m.maxMoveBps * 10_000n) return null;
    if (m.maxMoveBps > USER_MAX_MOVE_BPS || m.maxStaleness < USER_MIN_STALENESS || m.maxStaleness > L.CANON_MARK.maxStaleness) return null;
    if (!m.dex.equals(ctx.lean.deployment.dex) || !m.oracleAuth.equals(deriveOracleAuth(prog, rec.adapterCfg)[0])) return null;
    const feed = a.feed.toBase58();
    return list.feeds.find((f) => f.feed === feed) ?? null;
  } catch { return null; }
}

/** the user-token markets among `records` (market -> its feed). The feed list is asked only when there is a candidate, and a list that cannot be read hides them, never the rest. */
export async function userMarketsOf<T extends { rec: Rec }>(ctx: AddonsContext, records: readonly T[]): Promise<Map<string, T & { feed: FeedInfo }>> {
  const out = new Map<string, T & { feed: FeedInfo }>();
  const cands = records.filter((c) => c.rec.oracleClass === 0 && c.rec.verified === 0);
  if (!cands.length) return out;
  const list = await listFeeds();
  if (!list?.feeds.length) return out;
  const infos = await ctx.conn.getMultipleAccountsInfo(cands.flatMap((c) => [c.rec.adapterCfg, c.rec.market]), "confirmed");
  cands.forEach((c, i) => {
    const feed = userMarketFeed(ctx, c.rec, list, infos[2 * i], infos[2 * i + 1]);
    if (feed) out.set(c.rec.market.toBase58(), { ...c, feed });
  });
  return out;
}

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

export async function listLauncherMarkets(ctx0: AddonsContext): Promise<LauncherMarketView[]> {
  const l = ctx0.dep.launcher;
  if (!l) return [];
  const cyc = cycleConnection(ctx0.conn);
  const rows = await launcherRecordRows(cyc, l.program);
  const ctx: AddonsContext = { ...ctx0, conn: answerRecordScansFrom(cyc, l.program, rows) }; // one batching connection for this read: shared cfg / registry / market reads are made once
  const cands = rows.flatMap((r) => { try { return [{ key: r.pubkey, rec: L.parseMarketRecord(r.account.data as Buffer) }]; } catch { return []; } })
    .filter((c) => c.rec.cfg.equals(l.cfg)); // other cfgs are never ours: skip the 12-arg read for them
  if (!cands.length) return [];
  await cyc.prefetch(cands.flatMap((c) => [c.rec.market, c.rec.adapterCfg])); // a failed batch fails the read (retried with backoff), never one request per market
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
      protocolBps: r.protocolBps, bufferBps: r.bufferBps, lpBps: r.lpBps, creatorBps: 10_000n - r.protocolBps - r.bufferBps - r.lpBps,
      oracleClass: r.oracleClass, feedLabel, launchSlot: r.launchSlot, oracleCfg: r.adapterCfg,
    });
  }
  // user-token markets are never verified on chain, so `findMarketRecord` cannot list them: they are listed by their feed (userMarketFeed)
  for (const c of (await userMarketsOf(ctx, cands)).values()) {
    const r = c.rec, m = parseMarket((await ctx.conn.getAccountInfo(r.market, "confirmed"))!.data as Buffer);
    out.push({
      market: r.market, record: c.key, creator: r.creator, marketId: r.marketId, verifiedLevel: 0, verified: false, user: c.feed,
      status: m.statusName.toLowerCase(), markPrice: m.markPrice, tradeFeeBps: m.tradeFeeBps,
      protocolBps: r.protocolBps, bufferBps: r.bufferBps, lpBps: r.lpBps, creatorBps: 10_000n - r.protocolBps - r.bufferBps - r.lpBps,
      oracleClass: r.oracleClass, feedLabel: `${userLabel(c.feed.displaySymbol, c.feed.mint, c.feed.flags)} price feed`, launchSlot: r.launchSlot, oracleCfg: r.adapterCfg,
    });
  }
  return out.sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
}
