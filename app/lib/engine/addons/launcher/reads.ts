/** Which markets are ours: the launch records of our launcher program, and of those the markets on a token's own price feed. A market made straight through Core has no record. */
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { parseMarket, companions } from "@percolator/lean";
import { feedsFor, type FeedInfo, type FeedList } from "@/lib/feeds/client";
import type { AddonsContext } from "../context";
import { readsOf, sharedRead, LEAN_SLOW_POLL_MS } from "../../poll";
import { scanAccounts } from "../../scan";
import { marketCostsMore } from "./token-costs";

const { launcher: L, feedRelay: F, riskController: RC } = companions;
export const RECORD_MAGIC = bs58.encode(Buffer.from([0x50, 0x4c, 0x4d, 0x52]));

type Account = { owner: PublicKey; data: Uint8Array } | null | undefined;
type Rec = ReturnType<typeof L.parseMarketRecord>;
/** what a listed user market carries besides its feed: the feed program that must own it, and its relay */
export interface UserMarket { feed: FeedInfo; program: string; relay: PublicKey }
/** FeedRelay's source type for one of our own price feeds */
const SOURCE_PUSH = 4;
/**
 * Is this record a market on one of our token feeds? The programs hold such a market to its terms (FeedRelay 982, 983), so only that the market is what those rules apply to is
 * checked here, and what the programs leave open: the fees and the smallest margin (token-costs.ts). The terms are looked at too: a relay that was made for a market at this key on another dex never
 * compared ours with them. Its price comes from the relay the record names, that relay reads a feed of OUR pusher set, and the list knows which token the
 * feed is for. Anything else is a stranger's market: null.
 */
export function userMarketFeed(ctx: AddonsContext, rec: Rec, list: FeedList, relay: Account, market: Account, onUnread?: () => void): UserMarket | null {
  const prog = ctx.dep.feedRelay, core = ctx.lean.deployment.programs.percolator;
  if (!prog || rec.oracleClass !== L.ORACLE_CLASS.feedRelay || !relay || !market || !relay.owner.equals(prog) || !market.owner.equals(core)) return null;
  try {
    const c = F.parseRelayCfg(Buffer.from(relay.data)), m = parseMarket(Buffer.from(market.data));
    if (c.mode !== 1 || c.sourceType !== SOURCE_PUSH || !c.market.equals(rec.market) || !c.sourceFeedId.equals(new PublicKey(list.set).toBuffer()) || c.sourceOwner.toBase58() !== list.program) return null;
    if (!RC.isUserMarket(m) || !F.userTermsOk(m) || !m.dex.equals(ctx.lean.deployment.dex) || !m.oracleAuth.equals(F.deriveRelayPda(prog, rec.adapterCfg)[0]) || marketCostsMore(m, null)) return null;
    const key = c.sourceAccount.toBase58(), feed = list.feeds.find((f) => f.feed === key);
    if (!feed && list.unread?.includes(key)) onUnread?.();
    return feed ? { feed, program: list.program, relay: rec.adapterCfg } : null;
  } catch { return null; }
}
/** records only the list of feeds can say something about: on a relay and not activated */
export const mayBeUserMarket = (rec: Rec): boolean => rec.oracleClass === L.ORACLE_CLASS.feedRelay && rec.verified === 0;

/** the user-token markets among `records` (market -> its feed). The feed list is asked only when there is a candidate, and a list that cannot be read hides them, never the rest.
 *  `onUnread` hears of a market that would be one of them, but whose feed the list cannot say anything about yet */
export async function userMarketsOf<T extends { rec: Rec }>(ctx: AddonsContext, records: readonly T[], onUnread?: (record: T) => void): Promise<Map<string, T & UserMarket>> {
  const out = new Map<string, T & UserMarket>();
  const cands = records.filter((c) => mayBeUserMarket(c.rec));
  if (!cands.length) return out;
  const list = await feedsFor(ctx.conn);
  if (!list || !(list.feeds.length || list.unread?.length)) return out;
  const infos = await ctx.conn.getMultipleAccountsInfo(cands.flatMap((c) => [c.rec.adapterCfg, c.rec.market]), "confirmed");
  cands.forEach((c, i) => {
    const user = userMarketFeed(ctx, c.rec, list, infos[2 * i], infos[2 * i + 1], () => onUnread?.(c));
    if (user) out.set(c.rec.market.toBase58(), { ...c, ...user });
  });
  return out;
}

/** every MarketRecord of the launcher program: ONE scan a minute for the launcher list and the Market limits poll together (a send or a manual refresh forces a fresh one) */
export function launcherRecordRows(conn: AddonsContext["conn"], program: PublicKey) {
  return sharedRead(`${readsOf(conn)}gpa:launcher:${program.toBase58()}`, LEAN_SLOW_POLL_MS, () => scanAccounts(conn, program, [{ dataSize: L.MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: RECORD_MAGIC } }]));
}

/**
 * Every config our markets were launched under: the one new markets get, and the ones before it. A market keeps the config it was made with, so a new one must not make the older markets strangers.
 * An earlier config that names another dex or another Core is not ours: the manifest may still list it. What a config names never changes, so it is read once
 */
export async function ourCfgs(ctx: AddonsContext): Promise<readonly PublicKey[]> {
  const l = ctx.dep.launcher; if (!l) return [];
  if (!l.older?.length) return [l.cfg];
  const { dex, programs } = ctx.lean.deployment, key = [l.program, dex, programs.percolator, ...l.older].map(String).join();
  // each reader its own (readsOf): the page file's reader fails on what its file lacks, and the server records every file's reads
  const older = await sharedRead(`${readsOf(ctx.conn)}older:${key}`, 3_600_000, () => ctx.conn.getMultipleAccountsInfo(l.older!, "confirmed"), (x) => x.every(Boolean));
  return [l.cfg, ...l.older.filter((_, i) => { const a = older[i]; if (!a || !a.owner.equals(l.program)) return false; try { const c = L.parseLauncherCfg(Buffer.from(a.data)); return c.dex.equals(dex) && c.percolator.equals(programs.percolator); } catch { return false; } })];
}
/** launched by us? */
export const isOurs = (cfgs: readonly PublicKey[], rec: { cfg: PublicKey }): boolean => cfgs.some((c) => c.equals(rec.cfg));
/** Of the records that name one market, the one of the market that is there now: a closed market can be made again at its address, and the record of the old one stays. Without the market: the latest */
export function recordOfNow<T extends { rec: Pick<Rec, "marketId"> }>(rows: readonly T[], marketId: bigint | null): T | undefined {
  return marketId === null ? rows.reduce<T | undefined>((a, b) => (!a || b.rec.marketId > a.rec.marketId ? b : a), undefined) : rows.find((r) => r.rec.marketId === marketId);
}
