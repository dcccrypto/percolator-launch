/**
 * GET /api/lean/candles/BTC?timeframe=minute|hour|day&aggregate=1|5|15|4[&before=<unix seconds>] -> { candles, poolAddress: null, source }
 * Same answer shape as /api/chart/[mint], so the trade chart reads either. Only the listed symbols and bar sizes; one upstream read per bar size and
 * 20 s per instance, and the CDN shares it across visitors. A failure is 502 and never cached.
 */
import { type NextRequest, NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { BAR_SECS, indexCandles, isIndexSymbol } from "@/lib/engine/index/candles";
import { boundedSet } from "@/lib/bounded-map";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";
const MEMO_MS = 20_000, MAX_ENTRIES = 200;
const memo = new Map<string, { at: number; p: ReturnType<typeof indexCandles> }>();
const NO_STORE = { "Cache-Control": "no-store" };

async function handleGet(req: NextRequest, { params }: { params: Promise<{ symbol: string }> }): Promise<NextResponse> {
  const { symbol } = await params, q = req.nextUrl.searchParams;
  const secs = BAR_SECS[`${q.get("timeframe") ?? "hour"}:${q.get("aggregate") ?? "1"}`];
  if (!isLeanEngine() || !isIndexSymbol(symbol)) return NextResponse.json({ error: "no index for this market" }, { status: 404, headers: NO_STORE });
  if (!secs) return NextResponse.json({ error: "unsupported bar size" }, { status: 400, headers: NO_STORE });
  const b = q.get("before"), now = Math.floor(Date.now() / 1000);
  // aligned to the bar, so visitors share cache entries and a caller cannot mint endless keys
  const before = b && /^\d{9,11}$/.test(b) && Number(b) < now ? Math.floor(Number(b) / secs) * secs : null;
  const key = `${symbol}:${secs}:${before ?? "live"}`, hit = memo.get(key);
  let p = hit && Date.now() - hit.at < MEMO_MS ? hit.p : undefined;
  if (!p) { p = indexCandles(symbol, secs, before); boundedSet(memo, key, { at: Date.now(), p }, MAX_ENTRIES); }
  try {
    const r = await p;
    return NextResponse.json({ ...r, poolAddress: null, at: memo.get(key)?.at }, { headers: { "Cache-Control": before ? "public, s-maxage=86400" : "public, s-maxage=20, stale-while-revalidate=60" } });
  } catch {
    memo.delete(key);
    return NextResponse.json({ error: "price history unavailable" }, { status: 502, headers: NO_STORE });
  }
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/candles/[symbol]", handleGet);
