/**
 * The names of markets that are on no list any more. What a market follows is written in its price relay, and the list of feeds (or the deployment's own majors) says which token that is; it
 * stays true after the market was taken off, ended, or left behind in an earlier dex. For showing only.
 */
import { companions } from "@percolator/lean";
import { PublicKey } from "@solana/web3.js";
import { feedUnit, feedsFor, userLabel, type FeedList } from "@/lib/feeds/client";
import type { AddonsContext } from "../context";
import { launcherRecordRows } from "../launcher/reads";
import { LEAN_SLOW_POLL_MS, readsOf, sharedRead } from "../../poll";
import { tickerOf } from "../../per-token";
import { scanAccounts } from "../../scan";
import { RELAY_CFG_SIZE } from "./rc";

const { feedRelay: F, launcher: L } = companions;
/** what is said when the name cannot be known: plain words, and never an address */
export const NAMELESS = "Older market";
export interface KnownName { /** the token's ticker */ name: string; /** its mint, for its picture; null for a major of the deployment */ mint: string | null; /** how many tokens one unit of the market counts (per-token.ts); null = not known */ unitExp?: number | null }
/** the same for a market that is listed, while nothing says what it follows */
export const UNNAMED = "Unnamed market";

type Relay = Pick<ReturnType<typeof F.parseRelayCfg>, "sourceAccount" | "sourceFeedId">;
/** what a relay follows, in people's words; null = nobody here knows */
export function nameOfRelay(c: Relay, list: Pick<FeedList, "feeds"> | null, majors: Readonly<Record<string, { feedId: string }>> | undefined): KnownName | null {
  const at = c.sourceAccount.toBase58(), f = list?.feeds.find((x) => x.feed === at);
  if (f) return { name: userLabel(tickerOf(f.displaySymbol, f.unitExp), f.mint, f.flags), mint: f.mint, unitExp: f.unitExp };
  const id = Buffer.from(c.sourceFeedId).toString("hex").toLowerCase(), major = Object.entries(majors ?? {}).find(([, m]) => m.feedId.toLowerCase().replace(/^0x/, "") === id);
  return major ? { name: major[0], mint: null } : null;
}

/** by market address; a market that is not in the answer has no name that can be known now */
export async function namesOf(ctx: AddonsContext, markets: readonly string[]): Promise<Map<string, KnownName>> {
  const out = new Map<string, KnownName>(), want = new Set(markets), prog = ctx.dep.feedRelay;
  if (!want.size || !prog) return out;
  const list = await feedsFor(ctx.conn).catch(() => null), majors = ctx.dep.pyth?.feeds;
  // two relays that name one market differently: neither is believed here, the launch record below says which is the market's own
  const split = new Set<string>();
  // a feed that no list names still says in its own account how it counts: what was traded there is then shown per token, and never a thousand times too high
  const feeds = new Map<string, PublicKey>();
  const take = (data: Uint8Array, own = false) => { try { const c = F.parseRelayCfg(Buffer.from(data)), k = c.market.toBase58(), n = want.has(k) ? nameOfRelay(c, list, majors) : null, was = out.get(k); if (!n) { if (want.has(k) && list && c.sourceType === F.USER_MARKET.relay.sourceType && (own || !feeds.has(k))) feeds.set(k, c.sourceAccount); return; } if (own || (!was && !split.has(k))) out.set(k, n); else if (was && (was.name !== n.name || was.mint !== n.mint)) { out.delete(k); split.add(k); } } catch { /* not a relay */ } };
  // the same list that the market list reads (views/read.ts), shared for a minute
  for (const r of await sharedRead(`${readsOf(ctx.conn)}gpa:relay:${prog.toBase58()}`, LEAN_SLOW_POLL_MS, () => scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }]))) take(r.account.data);
  // a list can come back short (scan.ts): what a market's launch record names is read by its address
  const left = [...want].filter((k) => !out.has(k)), l = ctx.dep.launcher;
  if (left.length && l) {
    const cfgs = (await launcherRecordRows(ctx.conn, l.program)).flatMap((r) => { try { const x = L.parseMarketRecord(Buffer.from(r.account.data)); return left.includes(x.market.toBase58()) ? [x.adapterCfg] : []; } catch { return []; } });
    if (cfgs.length) for (const a of await ctx.conn.getMultipleAccountsInfo(cfgs.slice(0, 100) as PublicKey[], "confirmed")) if (a?.owner.equals(prog)) take(a.data, true);
  }
  const bare = [...feeds].filter(([k]) => !out.has(k)).slice(0, 100);
  if (bare.length) (await ctx.conn.getMultipleAccountsInfo(bare.map(([, at]) => at), "confirmed").catch(() => [])).forEach((a, i) => { const unitExp = feedUnit(a); if (unitExp !== null) out.set(bare[i]![0], { name: NAMELESS, mint: null, unitExp }); });
  return out;
}
