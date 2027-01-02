/**
 * 24 h volume per market from the public indexer's trades (one row per user trade: fills, liquidations, closes). Server side (/api/lean/index-stats).
 * What counts as a trade: trade-rows.ts. A trade of the day without size or price makes its own market unknown and no other one.
 * A page of trades that is full and does not reach back 24 h would give a number that is too small, so nothing is returned then: "–", never a wrong figure.
 */
import { noTrade, withRow, type Traded } from "./trade-rows";

export const VOLUME_PAGE = 1000;
const DAY = 86_400_000;

/** USD notional per market address over the last 24 h; null = not known, for one market or for all of them */
export function dayVolume(rows: unknown, now = Date.now(), page = VOLUME_PAGE): Record<string, number | null> | null {
  if (!Array.isArray(rows)) return null;
  const by = new Map<string, Traded>();
  let oldest = Infinity;
  for (const r of rows as Record<string, unknown>[]) {
    const at = Date.parse(String(r?.created_at)), k = r?.slab_address;
    if (Number.isFinite(at)) oldest = Math.min(oldest, at);
    if (r && noTrade(r)) continue; // whatever else it lacks: its time can be missing too
    if (!Number.isFinite(at)) return null; // of which day it is, is not known
    if (at <= now - DAY) continue; // whatever an old row lacks
    if (typeof k !== "string") return null; // it could be any market's
    by.set(k, withRow(by.get(k), r));
  }
  return rows.length >= page && oldest > now - DAY ? null : Object.fromEntries([...by].map(([k, s]) => [k, s.usd]));
}

export async function readDayVolume(base: string | null, f: typeof fetch = fetch): Promise<Record<string, number | null> | null> {
  if (!base) return null;
  try {
    const get = (path: string) => f(`${base}${path}`, { cache: "no-store", signal: AbortSignal.timeout(6_000) });
    const [h, r] = await Promise.all([get("/health"), get(`/lean/trades?limit=${VOLUME_PAGE}`)]);
    // an indexer that is behind still answers with old trades: no number then, not a "$0"
    const health = h.ok ? ((await h.json()) as { status?: unknown; behind?: unknown }) : null;
    if (health?.status !== "ok" || health.behind === true) return null;
    return r.ok ? dayVolume(((await r.json()) as { trades?: unknown }).trades) : null;
  } catch { return null; }
}
