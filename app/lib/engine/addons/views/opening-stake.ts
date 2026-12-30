/**
 * What a creator put into the insurance fund of their own market when it was launched. The market opened on it, so this app does not offer it back while the market runs; what was
 * staked on top of it can leave. The program knows no such rule: it holds one receipt with shares and pays its owner. The first deposit is read from the recorded history.
 */
import { indexerUrl } from "../../indexer-url";

/** the first deposit of a fund leaves this many shares behind for good; the others are one for each unit of USDC */
const LEFT_BEHIND = 1_000n;
interface Deposit { amount?: string | number | null; slot?: string | number | null; actor?: string | null; slab_address?: string | null }

/** the shares of the creator's first deposit; null = the history does not say */
export function openingShares(rows: readonly Deposit[], market: string, creator: string): bigint | null {
  const own = rows.filter((r) => r.actor === creator && r.slab_address === market && r.slot != null && /^\d+$/.test(String(r.amount)));
  if (!own.length) return null;
  const amount = BigInt(own.reduce((a, b) => (Number(b.slot) < Number(a.slot) ? b : a)).amount!);
  return amount > LEFT_BEHIND ? amount - LEFT_BEHIND : 0n;
}
export async function readOpening(market: string, creator: string, f: typeof fetch = fetch): Promise<bigint | null> {
  const base = indexerUrl(); if (!base) return null;
  const r = await f(`${base}/lean/events?market=${market}&actor=${creator}&kind=buffer_deposit&limit=1000`, { cache: "no-store" });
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
