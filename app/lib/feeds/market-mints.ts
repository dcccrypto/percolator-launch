/**
 * The tokens that have a market: the ones with a price feed (a market is made from a feed; a feed costs its maker SOL and passes the pool checks).
 * Neither the page's price route nor the price stream reads a pool for any other token, whoever names it.
 */
export type MintLoader = () => Promise<readonly string[] | null>;

export class MarketMints {
  private set = new Set<string>();
  private triedAt = -Infinity;
  private loading: Promise<void> | null = null;
  private o: { now: () => number; ttlMs: number; missMs: number };
  constructor(private readonly load: MintLoader, o: { now?: () => number; ttlMs?: number; missMs?: number } = {}) { this.o = { now: Date.now, ttlMs: 30_000, missMs: 10_000, ...o }; }

  has(mint: string): boolean { return this.set.has(mint); }

  /** reads the list again if the last try is at least `missMs` old; a read that fails keeps the list as it was */
  refresh(): Promise<void> {
    if (this.loading) return this.loading;
    if (this.o.now() - this.triedAt < this.o.missMs) return Promise.resolve();
    this.triedAt = this.o.now();
    return (this.loading = (async () => {
      try { const got = await this.load(); if (got) this.set = new Set(got); } catch { /* the last list stays */ } finally { this.loading = null; }
    })());
  }

  /** a listed token is answered at once; an unknown one waits for a fresh look, so a market made a moment ago is not shut out for long */
  async listed(mint: string): Promise<boolean> {
    if (!this.set.has(mint)) await this.refresh();
    else if (this.o.now() - this.triedAt >= this.o.ttlMs) void this.refresh();
    return this.set.has(mint);
  }
}

/** the mints in an answer of GET /api/lean/feeds; null = that answer is not a list (switched off, not read to its end, not the list at all) */
export function mintsOfFeedList(j: unknown): string[] | null {
  const o = j && typeof j === "object" ? (j as { feeds?: unknown; off?: unknown }) : null;
  if (!o || o.off || !Array.isArray(o.feeds)) return null;
  return o.feeds.flatMap((f) => { const m = (f as { mint?: unknown } | null)?.mint; return typeof m === "string" ? [m] : []; });
}

/** the list as a deployment of the app publishes it */
export const feedListFrom = (url: string, f: typeof fetch = fetch): MintLoader => async () => {
  const res = await f(url, { signal: AbortSignal.timeout(10_000), cache: "no-store" });
  if (!res.ok) return null;
  const text = await res.text();
  return text.length > 2_000_000 ? null : mintsOfFeedList(JSON.parse(text));
};
