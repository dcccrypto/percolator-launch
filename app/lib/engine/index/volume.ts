/**
 * 24 h volume per market from the public indexer's trades (one row per user trade: fills, liquidations, closes). Server side (/api/lean/index-stats).
 * A page of trades that is full and does not reach back 24 h would give a number that is too small, so nothing is returned then: "–", never a wrong figure.
 */
export const VOLUME_PAGE = 1000;
const DAY = 86_400_000;

/** USD notional per market address over the last 24 h; null = not known */
export function dayVolume(rows: unknown, now = Date.now(), page = VOLUME_PAGE): Record<string, number> | null {
  if (!Array.isArray(rows)) return null;
  const out: Record<string, number> = {};
  let oldest = Infinity;
  for (const r of rows as Record<string, unknown>[]) {
    const at = Date.parse(String(r?.created_at)), usd = (Math.abs(Number(r?.size)) / 1e6) * (r?.price == null ? NaN : Number(r.price)), k = r?.slab_address;
    if (typeof k !== "string" || !Number.isFinite(at) || !Number.isFinite(usd)) return null; // a trade that cannot be counted: the sum would be wrong
    oldest = Math.min(oldest, at);
    if (at > now - DAY) out[k] = (out[k] ?? 0) + usd;
  }
  return rows.length >= page && oldest > now - DAY ? null : out;
}

export async function readDayVolume(base: string | null, f: typeof fetch = fetch): Promise<Record<string, number> | null> {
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
