/** GET /api/lean/index-stats -> { stats: { BTC: { last, change24h, high24h, low24h } | null, ... }, tokens: { <mint>: 24 h change in percent } (tokens with a price feed), lines: { <symbol or mint>: [[seconds ago, price against now], …] }, volume: { <market>: USD } | null }: the 24 h figures (market bar, market lists). volume null = not known. */
import { NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { readDayVolume } from "@/lib/engine/index/volume";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet } from "@/app/api/lean/faucet/core";
import { jupSearch } from "@/lib/feeds/collect";
import { readFeedLog } from "@/lib/feeds/feed-log";
import { readIds } from "@/lib/feeds/registrar";
import { INDEX_SYMBOLS, indexCandles, statsOf, type IndexCandle, type IndexStats } from "@/lib/engine/index/candles";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
type Day = { stats: Record<string, IndexStats | null>; tokens: Record<string, number>; lines: Record<string, [number, number][]>; volume: Record<string, number> | null };
let last: { at: number; p: Promise<Day> } | null = null;

/** the last 24 h of a major, a point an hour, each against the last one */
const lineOf = (rows: IndexCandle[], nowSec = Math.floor(Date.now() / 1000)): [number, number][] => {
  const day = rows.filter((c) => c.timestamp >= (nowSec - 86_400) * 1000), last = day.at(-1)?.close;
  return last ? day.filter((_, i) => (day.length - 1 - i) % 4 === 0).map((c) => [Math.max(0, nowSec - Math.floor(c.timestamp / 1000)), c.close / last]) : [];
};
const majors = async () => Promise.all(INDEX_SYMBOLS.map(async (s) => ({ s, rows: await indexCandles(s, 900, null).then((r) => r.candles).catch(() => null) })));
/** a token's line from the changes Jupiter gives with the same answer: the price 24 h, 6 h, 1 h and 5 min ago, and now. No other read goes out for it */
const AGO = [["change24h", 86_400], ["change6h", 21_600], ["change1h", 3_600], ["change5m", 300]] as const;
/** one request for all of them, and only for mints from our own feed log: nothing the caller says goes out */
const tokens = async (): Promise<Pick<Day, "tokens" | "lines">> => {
  const ids = readIds(); if (!ids || !clusterAllowsFaucet()) return { tokens: {}, lines: {} };
  const mints = [...new Set((await readFeedLog(getServerConnection(), ids)).map((f) => f.event.m))].slice(-100).sort();
  const found = mints.length ? await jupSearch(mints.join(",")) : [];
  return {
    tokens: Object.fromEntries(found.flatMap((t) => (t.change24h == null ? [] : [[t.id, t.change24h]]))),
    lines: Object.fromEntries(found.flatMap((t) => {
      const points = AGO.flatMap(([k, ago]): [number, number][] => { const c = t[k]; return c == null || c <= -100 ? [] : [[ago, 1 / (1 + c / 100)]]; });
      return points.length >= 2 ? [[t.id, [...points, [0, 1] as [number, number]]]] : [];
    })),
  };
};
/** a read that fails (a busy node or token service) is answered with the last good one, not older than this: the lists keep their 24 h column */
const TOKENS_KEPT_MS = 10 * 60_000;
let good: { at: number; v: Pick<Day, "tokens" | "lines"> } | null = null;
const tokensOrLast = () => tokens().then((v) => { good = { at: Date.now(), v }; return v; }, () => (good && Date.now() - good.at <= TOKENS_KEPT_MS ? good.v : { tokens: {}, lines: {} }));
const read = async (): Promise<Day> => {
  const [m, volume, t] = await Promise.all([majors(), readDayVolume(indexerUrl()), tokensOrLast()]);
  return { stats: Object.fromEntries(m.map(({ s, rows }) => [s, rows ? statsOf(rows) : null])), volume, tokens: t.tokens, lines: { ...Object.fromEntries(m.flatMap(({ s, rows }) => (rows ? [[s, lineOf(rows)]] : []))), ...t.lines } };
};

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
