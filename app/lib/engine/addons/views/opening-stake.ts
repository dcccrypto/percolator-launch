/**
 * What the creator of a market started it with in its insurance fund. The market opened on it, so this site does not offer it back while the market runs; what is in the fund on top of it can
 * leave. This is a rule of this site for now, not of the programs: they hold one receipt with shares and pay its owner. The amount is read from the recorded history (the indexer), as the
 * creator's first deposit into that market's fund. What cannot be read is not guessed: then none of the creator's stake in that market is offered, and the page says so.
 */
import { indexerUrl } from "../../indexer-url";

/** what the wallet's stake in a market is to the rule: not held by it | the creator's, market running | the creator's, ended with positions open | the market is not read yet */
export type Own = false | "runs" | "ending" | "unread";

const until = (own: Own) => (own === "ending" ? "until every position is settled" : "while the market runs");
export const staysLine = (kept: string, own: Own): string => `${kept} stays in ${until(own)}. A rule of this site for now.`;
export const STAYS_HELP = "This site keeps the stake you started this market with in its insurance fund, with what it earns, while the market runs and while an ended market still has open positions. This is a rule of this site for now: the program does not hold it.";
export const askedTooMuch = (own: Own): string => `You asked for more than this site offers ${until(own)}. Press Keep staking. A rule of this site for now.`;
/** before a launch, after what is said of when the starting money comes back (start-money.ts START_RULE) */
export const STAKE_BACK = "Your insurance stake comes back then too, once nobody holds a position.";
export const OPENING_READING = "Reading what you started with. Nothing is offered until then.";
export const OPENING_UNREAD = "What you started with could not be read, so none of this stake is offered now. This page asks again on its own.";
export const MARKET_UNREAD = "Reading the market. Nothing is offered until then.";

/** the first deposit of a fund leaves this many shares behind for good; the others are one for each unit of USDC */
const LEFT_BEHIND = 1_000n;
/** the longest list the indexer gives. As many rows as this may not hold the first deposit any more */
const MOST = 1000;
interface Deposit { amount?: string | number | null; slot?: string | number | null; ix_index?: number | null; actor?: string | null; slab_address?: string | null }

/** the shares of the creator's first deposit; null = the history does not say */
export function openingShares(rows: readonly Deposit[], market: string, creator: string): bigint | null {
  const own = rows.filter((r) => r.actor === creator && r.slab_address === market && r.slot != null && /^\d+$/.test(String(r.amount)));
  if (!own.length || rows.length >= MOST) return null;
  const amount = BigInt(own.reduce((a, b) => ((Number(b.slot) - Number(a.slot) || (b.ix_index ?? 0) - (a.ix_index ?? 0)) < 0 ? b : a)).amount!);
  return amount > LEFT_BEHIND ? amount - LEFT_BEHIND : 0n;
}
export async function readOpening(market: string, creator: string, f: typeof fetch = fetch): Promise<bigint | null> {
  const base = indexerUrl(); if (!base) return null;
  const r = await f(`${base}/lean/events?market=${market}&actor=${creator}&kind=buffer_deposit&limit=${MOST}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
  const j = (await r.json()) as { events?: unknown };
  if (!Array.isArray(j.events)) throw new Error("not a list");
  return openingShares(j.events as Deposit[], market, creator);
}
/** the shares of each receipt that stay; `opening` null = not known: then all of them */
export function sharesKept(held: readonly bigint[], opening: bigint | null): bigint[] {
  if (opening === null) return [...held];
  let left = opening;
  return held.map((h) => { const k = h < left ? h : left; left -= k; return k; });
}
