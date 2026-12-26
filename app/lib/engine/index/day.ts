/**
 * The last 24 h of every market from our own record: the indexer's hourly bars of each market's mark, also of a market that never traded. Server side (/api/lean/day).
 * Nothing outside is asked, so the lists do not wait for a price service. What the record does not reach back to is said (`hours`, `since`), never guessed.
 */
const HOUR = 3_600_000, DAY = 86_400_000;
const MARKETS_MAX = 500, AT_ONCE = 8, READ_MS = 4_000;

export interface Bar { t: number; o: string; c: string }
export interface OwnDay {
  /** percent over the last 24 h; null = our record is younger than that */
  change24h: number | null;
  /** then: percent since the first price we have */
  since: number | null;
  /** hours of the day our record covers */
  hours: number;
  /** at most 25 points `[seconds before now, price against now]`, oldest first */
  line: [number, number][];
}

const four = (x: number) => Math.round(x * 10_000) / 10_000;

/** one market's day from its hourly bars (oldest first) and the mark of now */
export function ownDay(bars: readonly Bar[], mark: number, now: number): OwnDay | null {
  const seen = bars.filter((b) => b.t < now && Number(b.o) > 0 && Number(b.c) > 0), cut = now - DAY;
  if (!(mark > 0) || !seen.length) return null;
  const before = seen.filter((b) => b.t + HOUR <= cut).at(-1), within = seen.filter((b) => b.t + HOUR > cut), start = within[0];
  // the price 24 h ago: the bar that covers that moment (or began within the hour after it), else the last one before it
  const then = start && start.t <= cut + HOUR ? Number(start.o) : before ? Number(before.c) : null;
  const first = then ?? Number(start!.o), firstAgo = then !== null ? DAY / 1000 : Math.round((now - start!.t) / 1000);
  const points = within.map((b): [number, number] => [Math.round((now - b.t - HOUR) / 1000), four(Number(b.c) / mark)]).filter(([ago]) => ago > 0 && ago < firstAgo).slice(-23);
  const pct = Math.round((mark / first - 1) * 10_000) / 100;
  return { change24h: then === null ? null : pct, since: then === null ? pct : null, hours: Math.min(24, Math.round(firstAgo / 3600)), line: [[firstAgo, four(first / mark)], ...points, [0, 1]] };
}

/** null = not known (no indexer, or it is behind). Bars are asked once an hour for each market; the mark of now comes with one request for all of them */
export function dayReader(base: () => string | null, f: typeof fetch = (u, i) => fetch(u, i), now: () => number = Date.now) {
  const kept = new Map<string, { hour: number; bars: Bar[] }>();
  return async (): Promise<Record<string, OwnDay> | null> => {
    const url = base();
    if (!url) return null;
    const get = async <T,>(path: string): Promise<T> => {
      const r = await f(`${url}${path}`, { cache: "no-store", signal: AbortSignal.timeout(READ_MS) });
      if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
      return (await r.json()) as T;
    };
    const [health, stats] = await Promise.all([get<{ status?: unknown; behind?: unknown }>("/health"), get<{ markets?: Record<string, { markE6?: string | null; status?: string }> }>("/lean/market-stats")]);
    // an indexer that is behind would give the change of some time ago as the change of now
    if (health.status !== "ok" || health.behind === true || !stats.markets) return null;
    const markets = Object.entries(stats.markets).filter(([, m]) => m.markE6 && m.status !== "ended").slice(0, MARKETS_MAX);
    const hour = Math.floor(now() / HOUR), due = markets.filter(([k]) => kept.get(k)?.hour !== hour);
    let next = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
      for (let i = next++; i < due.length; i = next++) {
        const k = due[i]![0];
        // a read that fails keeps the bars of before; the next round asks again
        try { const j = await get<{ candles?: Bar[] }>(`/lean/candles?market=${encodeURIComponent(k)}&secs=3600`); if (Array.isArray(j.candles)) kept.set(k, { hour, bars: j.candles.slice(-30) }); } catch { /* next round */ }
      }
    }));
    const out: Record<string, OwnDay> = {};
    for (const [k, m] of markets) { const d = ownDay(kept.get(k)?.bars ?? [], Number(m.markE6), now()); if (d) out[k] = d; }
    return out;
  };
}
