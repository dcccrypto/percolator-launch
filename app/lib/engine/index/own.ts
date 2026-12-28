/**
 * Our own candles of a market: the indexer's bars of its mark (GET /lean/candles), for every market, also one that never traded. Read in the browser.
 * A row is `{ t: unix ms, o, h, l, c: quote atoms per MARKET unit }`; what is returned is PER TOKEN, as the pool's and the exchanges' bars are.
 */
import { indexerUrl } from "@/lib/engine/indexer-url";
import { tokenUsd } from "@/lib/engine/per-token";
import { normalizeBars, type ProviderBar } from "@/lib/tv/data/provider";

export function ownCandlesUrl(slab: string, secs: number, beforeSec: number | null, base: string | null = indexerUrl()): string | null {
  return base ? `${base}/lean/candles?market=${encodeURIComponent(slab)}&secs=${secs}${beforeSec === null ? "" : `&before=${Math.floor(beforeSec) * 1000}`}` : null;
}

const atoms = (v: unknown): number | null => (typeof v === "string" && /^\d{1,20}$/.test(v) ? Number(v) : null);

/** `per`: tokens in one unit of the market (per-token.ts). No volume: the volume under the pool's bars is the pool's, and ours is another number */
export function ownBars(body: unknown, per: bigint): ProviderBar[] {
  const rows = (body as { candles?: unknown } | null)?.candles;
  if (!Array.isArray(rows)) return [];
  const px = (v: unknown): number => { const a = atoms(v); return a === null ? NaN : tokenUsd(BigInt(v as string), per); };
  return normalizeBars((rows as Record<string, unknown>[]).flatMap((r) => (typeof r?.t === "number" ? [{ timeSec: Math.floor(r.t / 1000), open: px(r.o), high: px(r.h), low: px(r.l), close: px(r.c), volume: 0 }] : [])));
}

/**
 * One series of the two: ours from our first bar to our last, the outside one before and after. Both ascending, in one unit.
 * The volume under a bar of ours is the pool's for the same time: ours has none (ownBars), and nought there would say that nobody traded
 */
export function joinBars(outside: readonly ProviderBar[], own: readonly ProviderBar[], secs: number): ProviderBar[] {
  if (!own.length) return [...outside];
  const bucket = (b: ProviderBar) => Math.floor(b.timeSec / secs), from = bucket(own[0]!), to = bucket(own.at(-1)!);
  const theirs = new Map(outside.map((b) => [bucket(b), b.volume]));
  return [...outside.filter((b) => bucket(b) < from), ...own.map((b) => ({ ...b, volume: theirs.get(bucket(b)) ?? b.volume })), ...outside.filter((b) => bucket(b) > to)];
}
