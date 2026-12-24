/** GET /api/lean/index-stats -> { stats: { BTC: { last, change24h, high24h, low24h } | null, ... }, volume: { <market>: USD } | null }: the 24 h figures (market bar, market lists). volume null = not known. */
import { NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { readDayVolume } from "@/lib/engine/index/volume";
import { INDEX_SYMBOLS, indexCandles, statsOf, type IndexStats } from "@/lib/engine/index/candles";

export const dynamic = "force-dynamic";
type Day = { stats: Record<string, IndexStats | null>; volume: Record<string, number> | null };
let last: { at: number; p: Promise<Day> } | null = null;

const stats = async () => Object.fromEntries(await Promise.all(INDEX_SYMBOLS.map(async (s) => [s, await indexCandles(s, 900, null).then((r) => statsOf(r.candles)).catch(() => null)] as const)));
const read = async (): Promise<Day> => { const [s, volume] = await Promise.all([stats(), readDayVolume(indexerUrl())]); return { stats: s, volume }; };

export async function GET(): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  if (!last || Date.now() - last.at > 30_000) last = { at: Date.now(), p: read() };
  const day = await last.p;
  const any = Object.values(day.stats).some(Boolean);
  if (!any) last = null;
  return NextResponse.json(day, { headers: { "Cache-Control": any ? "public, s-maxage=30, stale-while-revalidate=120" : "no-store" } });
}
