/**
 * The names of markets that are on no list any more. What a market follows is written in its price relay, and the list of feeds says which token that is; it
 * stays true after the market was taken off or ended. For showing only.
 */
import { companions } from "@percolator/lean";
import { PublicKey } from "@solana/web3.js";
import { BusyError, feedUnit, feedsFor, userLabel, type FeedList } from "@/lib/feeds/client";
import type { AddonsContext } from "../context";
import { launcherRecordRows } from "../launcher/reads";
import { LEAN_SLOW_POLL_MS, readsOf, sharedRead } from "../../poll";
import { tickerOf } from "../../per-token";
import { scanAccounts } from "../../scan";
import { RELAY_CFG_SIZE } from "./rc";

const { feedRelay: F, launcher: L } = companions;
/** what is said when the name cannot be known: plain words, and never an address */
export const NAMELESS = "Older market";
/** stands where a name comes: the list or the answer is still on its way, and nothing is known about the market yet */
export const NAME_COMES = "Loading…";
export interface KnownName { /** the token's ticker */ name: string; /** its mint, for its picture; null = not known */ mint: string | null; /** how many tokens one unit of the market counts (per-token.ts); null = not known */ unitExp?: number | null }
/** the same for a market that is listed, while nothing says what it follows */
export const UNNAMED = "Unnamed market";

/** what a relay follows, in people's words; null = nobody here knows */
export function nameOfRelay(c: Pick<ReturnType<typeof F.parseRelayCfg>, "sourceAccount">, list: Pick<FeedList, "feeds"> | null): KnownName | null {
  const at = c.sourceAccount.toBase58(), f = list?.feeds.find((x) => x.feed === at);
  return f ? { name: userLabel(tickerOf(f.displaySymbol, f.unitExp), f.mint, f.flags), mint: f.mint, unitExp: f.unitExp } : null;
}

/**
 * By market address; a market that is not in the answer has no name that can be known. Throws when a list or the chain could not be read: that is no answer, and nobody may take it for one.
 * `unsure` is filled with those that this is no full answer for: only an older copy of the list was there (a name from it is given all the same), or the list cannot speak of their feed so far.
 * `split` with those that have no name because two relays contradict each other: that is said of them, while of one that is merely not in the answer nothing is.
 */
export async function namesOf(ctx: AddonsContext, markets: readonly string[], unsure: Set<string> = new Set(), split: Set<string> = new Set()): Promise<Map<string, KnownName>> {
  const out = new Map<string, KnownName>(), want = new Set(markets), prog = ctx.dep.feedRelay;
  if (!want.size || !prog) return out;
  const list = await feedsFor(ctx.conn);
  if (!list) throw new BusyError("The list of tokens could not be read."); // feedsFor never throws: null is a list that was never readable. One that is known to be empty is a list
  // two relays that name one market differently (`split`): neither is believed here, the launch record below says which is the market's own
  // those with a relay whose feed the list cannot speak of yet (an older copy of it cannot of any feed that it lacks): until it can, that two relays contradict each other does not end the wait. Which one is the market's own the launch record says, then only that one counts
  const late = new Set(list.unread ?? []), waits = new Set<string>();
  // a feed that no list names still says in its own account how it counts: what was traded there is then shown per token, and never a thousand times too high
  const feeds = new Map<string, PublicKey>();
  const take = (data: Uint8Array, own = false) => { try { const c = F.parseRelayCfg(Buffer.from(data)), k = c.market.toBase58(), n = want.has(k) ? nameOfRelay(c, list) : null, was = out.get(k); if (!n) { if (want.has(k) && c.sourceType === F.USER_MARKET.relay.sourceType) { if (own || !feeds.has(k)) feeds.set(k, c.sourceAccount); if (list.stale || late.has(c.sourceAccount.toBase58())) waits.add(k); else if (own) waits.delete(k); } return; } if (own || (!was && !split.has(k))) out.set(k, n); else if (was && (was.name !== n.name || was.mint !== n.mint)) { out.delete(k); split.add(k); } } catch { /* not a relay */ } };
  // the same list that the market list reads (views/read.ts), shared for a minute
  for (const r of await sharedRead(`${readsOf(ctx.conn)}gpa:relay:${prog.toBase58()}`, LEAN_SLOW_POLL_MS, () => scanAccounts(ctx.conn, prog, [{ dataSize: RELAY_CFG_SIZE }]))) take(r.account.data);
  // a list can come back short (scan.ts): what a market's launch record names is read by its address
  const left = [...want].filter((k) => !out.has(k)), l = ctx.dep.launcher;
  if (left.length && l) {
    const cfgs = (await launcherRecordRows(ctx.conn, l.program)).flatMap((r) => { try { const x = L.parseMarketRecord(Buffer.from(r.account.data)); return left.includes(x.market.toBase58()) ? [x.adapterCfg] : []; } catch { return []; } });
    if (cfgs.length) for (const a of await ctx.conn.getMultipleAccountsInfo(cfgs.slice(0, 100) as PublicKey[], "confirmed")) if (a?.owner.equals(prog)) take(a.data, true);
  }
  const bare = [...feeds].filter(([k]) => !out.has(k)).slice(0, 100);
  if (bare.length) (await ctx.conn.getMultipleAccountsInfo(bare.map(([, at]) => at), "confirmed")).forEach((a, i) => { const unitExp = feedUnit(a); if (unitExp !== null) out.set(bare[i]![0], { name: NAMELESS, mint: null, unitExp }); });
  for (const m of want) { const n = out.get(m); const none = !n || n.name === NAMELESS; if (list.stale || (none && waits.has(m))) { unsure.add(m); if (none) out.delete(m); } if (waits.has(m)) split.delete(m); }
  return out;
}
