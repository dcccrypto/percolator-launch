/** GET /api/lean/index-stats -> { stats: { BTC: { last, change24h, high24h, low24h } | null, ... } }: the 24 h figures of the majors (market bar, market selector). */
import { NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { INDEX_SYMBOLS, indexCandles, statsOf, type IndexStats } from "@/lib/engine/index/candles";

export const dynamic = "force-dynamic";
let last: { at: number; p: Promise<Record<string, IndexStats | null>> } | null = null;

const read = async () => Object.fromEntries(await Promise.all(INDEX_SYMBOLS.map(async (s) => [s, await indexCandles(s, 900, null).then((r) => statsOf(r.candles)).catch(() => null)] as const)));

export async function GET(): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  if (!last || Date.now() - last.at > 30_000) last = { at: Date.now(), p: read() };
  const stats = await last.p;
  const any = Object.values(stats).some(Boolean);
  if (!any) last = null;
  return NextResponse.json({ stats }, { headers: { "Cache-Control": any ? "public, s-maxage=30, stale-while-revalidate=120" : "no-store" } });
}
