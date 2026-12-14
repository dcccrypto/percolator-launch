/**
 * Launcher discovery: every MarketRecord of OUR launcher program, kept only if `isOurMarket` against the deployment's canonical cfg,
 * joined with the Core Market account. A market made straight through Core (no record), or a record under a non-canonical cfg, is never listed.
 */
import { PublicKey } from "@solana/web3.js";
import bs58 from "bs58";
import { parseMarket } from "@percolator/lean";
import { MARKET_RECORD_SIZE, deriveSplitPda, isOurMarket, parseMarketRecord } from "../vendor/launcher";
import type { AddonsContext } from "../context";
import { parseAdapterFeed } from "./plans";

const RECORD_MAGIC = bs58.encode(Buffer.from([0x50, 0x4c, 0x4d, 0x52])); // u32 LE 0x524d4c50 at offset 0

export interface LauncherMarketView {
  market: PublicKey; record: PublicKey; creator: PublicKey; marketId: bigint;
  /** record.verified: 0 = created, not activated; 1 = verified (Toly OracleAdapter); 2 = verified (FeedRelay) */
  verifiedLevel: number; verified: boolean;
  status: string; markPrice: bigint; tradeFeeBps: bigint;
  protocolBps: bigint; bufferBps: bigint; lpBps: bigint; creatorBps: bigint;
  oracleClass: number; feedLabel: string; launchSlot: bigint;
  /** the oracle cfg the record pins: Toly OracleAdapter cfg (class 0) or the FeedRelay cfg (class 1) */
  oracleCfg: PublicKey;
}

export async function listLauncherMarkets(ctx: AddonsContext): Promise<LauncherMarketView[]> {
  const l = ctx.dep.launcher;
  if (!l) return [];
  const rows = await ctx.conn.getProgramAccounts(l.program, { commitment: "confirmed", filters: [{ dataSize: MARKET_RECORD_SIZE }, { memcmp: { offset: 0, bytes: RECORD_MAGIC } }] });
  const recs = rows.flatMap((r) => { try { return [{ key: r.pubkey, owner: r.account.owner, data: r.account.data as Buffer, rec: parseMarketRecord(r.account.data as Buffer) }]; } catch { return []; } });
  if (!recs.length) return [];
  const mkts = await ctx.conn.getMultipleAccountsInfo(recs.map((r) => r.rec.market), "confirmed");
  const adps = await ctx.conn.getMultipleAccountsInfo(recs.map((r) => r.rec.adapterCfg), "confirmed");
  const known = new Map<string, string>();
  const refs = Object.values(ctx.lean.deployment.markets);
  const refInfos = await ctx.conn.getMultipleAccountsInfo(refs.map((r) => r.adapterCfg), "confirmed");
  refs.forEach((r, i) => { try { known.set(parseAdapterFeed(refInfos[i]!.data as Buffer).feed.toBase58(), r.symbol); } catch { /* skip */ } });
  const p = ctx.lean.deployment.programs;
  const out: LauncherMarketView[] = [];
  recs.forEach(({ key, owner, data, rec }, i) => {
    const mi = mkts[i];
    if (!mi || !mi.owner.equals(p.percolator) || mi.data.length === 0) return;
    const ours = isOurMarket({ recordOwner: owner, recordData: data, market: rec.market, launcherId: l.program, canonicalCfgs: [l.cfg] });
    if (!ours.ours) return;
    let m; try { m = parseMarket(mi.data as Buffer); } catch { return; }
    if (!m.dex.equals(ctx.lean.deployment.dex)) return;
    // belt and braces: a launched market's fees go to this record's split PDA (the program pins it at birth)
    if (!m.rewardRecipient.equals(deriveSplitPda(l.program, key)[0])) return;
    let feedLabel = "unknown feed";
    if (rec.oracleClass === 1) feedLabel = "real funding (FeedRelay)";
    else { const a = adps[i]; try { const f = parseAdapterFeed(a!.data as Buffer); feedLabel = `${known.get(f.feed.toBase58()) ?? f.feed.toBase58().slice(0, 6) + "…"} price feed`; } catch { /* adapter cfg not created yet */ feedLabel = "price feed not set up"; } }
    out.push({
      market: rec.market, record: key, creator: rec.creator, marketId: rec.marketId, verifiedLevel: rec.verified, verified: ours.verified,
      status: m.statusName.toLowerCase(), markPrice: m.markPrice, tradeFeeBps: m.tradeFeeBps,
      protocolBps: rec.protocolBps, bufferBps: rec.bufferBps, lpBps: rec.lpBps, creatorBps: 10_000n - rec.protocolBps - rec.bufferBps - rec.lpBps,
      oracleClass: rec.oracleClass, feedLabel, launchSlot: rec.launchSlot, oracleCfg: rec.adapterCfg,
    });
  });
  return out.sort((a, b) => (a.marketId < b.marketId ? -1 : a.marketId > b.marketId ? 1 : 0));
}
