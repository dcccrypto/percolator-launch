/** GET /api/lean/index-stats -> { stats: { BTC: { last, change24h, high24h, low24h } | null, ... }, tokens: { <mint>: 24 h change in percent } (tokens with a price feed), volume: { <market>: USD } | null }: the 24 h figures (market bar, market lists). volume null = not known. */
import { NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { readDayVolume } from "@/lib/engine/index/volume";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet } from "@/app/api/lean/faucet/core";
import { jupSearch } from "@/lib/feeds/collect";
import { readFeedLog } from "@/lib/feeds/feed-log";
import { readIds } from "@/lib/feeds/registrar";
import { INDEX_SYMBOLS, indexCandles, statsOf, type IndexStats } from "@/lib/engine/index/candles";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
type Day = { stats: Record<string, IndexStats | null>; tokens: Record<string, number>; volume: Record<string, number> | null };
let last: { at: number; p: Promise<Day> } | null = null;

const stats = async () => Object.fromEntries(await Promise.all(INDEX_SYMBOLS.map(async (s) => [s, await indexCandles(s, 900, null).then((r) => statsOf(r.candles)).catch(() => null)] as const)));
/** one request for all of them, and only for mints from our own feed log: nothing the caller says goes out */
const tokens = async (): Promise<Record<string, number>> => {
  const ids = readIds(); if (!ids || !clusterAllowsFaucet()) return {};
  const mints = [...new Set((await readFeedLog(getServerConnection(), ids)).map((f) => f.event.m))].slice(-100).sort();
  return mints.length ? Object.fromEntries((await jupSearch(mints.join(","))).flatMap((t) => (t.change24h == null ? [] : [[t.id, t.change24h]]))) : {};
};
const read = async (): Promise<Day> => { const [s, volume, t] = await Promise.all([stats(), readDayVolume(indexerUrl()), tokens().catch(() => ({}))]); return { stats: s, volume, tokens: t }; };

async function handleGet(): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  if (!last || Date.now() - last.at > 30_000) last = { at: Date.now(), p: read() };
  const day = await last.p;
  const any = Object.values(day.stats).some(Boolean);
  if (!any) last = null;
  return NextResponse.json(day, { headers: { "Cache-Control": any ? "public, s-maxage=30, stale-while-revalidate=120" : "no-store" } });
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/index-stats", handleGet);
