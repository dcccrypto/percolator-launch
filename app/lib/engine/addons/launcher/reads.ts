/**
 * Launcher discovery: every MarketRecord of OUR launcher program, kept only when the SDK's `findMarketRecord` verdict (`isOurMarket`, v10 r13) says
 * `listable`: canonical cfg, verified, registry legs live, the Core market's identity (all of it read from ONE getAccountInfo(market)), mark live and on
 * the source. A market made straight through Core (no record), a record under a non-canonical cfg, or one whose mark left the feed is never listed.
 */
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { parseMarket, companions } from "@percolator/lean";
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
}

/** every MarketRecord of the launcher program: ONE scan a minute for the launcher list and the Market limits poll together (a send or a manual refresh forces a fresh one) */
export function launcherRecordRows(conn: AddonsContext["conn"], program: PublicKey) {
  return sharedRead(`gpa:launcher:${program.toBase58()}`, LEAN_SLOW_POLL_MS, () => conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: L.MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: RECORD_MAGIC } }] }));
}

export async function listLauncherMarkets(ctx0: AddonsContext): Promise<LauncherMarketView[]> {
  const l = ctx0.dep.launcher;
  if (!l) return [];
  const cyc = cycleConnection(ctx0.conn), ctx: AddonsContext = { ...ctx0, conn: cyc }; // one batching connection for this read: shared cfg / registry / market reads are made once
  const rows = await launcherRecordRows(ctx.conn, l.program);
  const cands = rows.flatMap((r) => { try { return [{ key: r.pubkey, rec: L.parseMarketRecord(r.account.data as Buffer) }]; } catch { return []; } })
    .filter((c) => c.rec.cfg.equals(l.cfg)); // other cfgs are never ours: skip the 12-arg read for them
  if (!cands.length) return [];
  await cyc.prefetch(cands.flatMap((c) => [c.rec.market, c.rec.adapterCfg])).catch(() => {});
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
  return out.sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
}
