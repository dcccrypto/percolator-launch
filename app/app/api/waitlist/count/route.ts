import { NextResponse } from "next/server";
import { getWaitlistServiceSupabase } from "@/lib/waitlist/supabase";
import { WITHOUT_PENDING } from "@/lib/waitlist/mainnet-list";

export const runtime = "nodejs";

// 5-second cache so the homepage counter doesn't hit Supabase on every page view
let _cache: { count: number; ts: number } | null = null;
const CACHE_MS = 5_000;

export async function GET() {
  if (_cache && Date.now() - _cache.ts < CACHE_MS) {
    return NextResponse.json(
      { count: _cache.count },
      { headers: { "Cache-Control": "s-maxage=5, stale-while-revalidate=30" } },
    );
  }

  try {
    // Entering an address does not move this number; confirming it does.
    const { count: rows, error } = await getWaitlistServiceSupabase()
      .from("waitlist")
      .select("id", { count: "exact", head: true })
      .or(WITHOUT_PENDING);
    if (error) {
      console.error("[waitlist count] query error", error);
      return NextResponse.json({ count: 0 }, { status: 200 });
    }
    const count = rows ?? 0;
    _cache = { count, ts: Date.now() };
    return NextResponse.json(
      { count },
      { headers: { "Cache-Control": "s-maxage=5, stale-while-revalidate=30" } },
    );
  } catch (err) {
    console.error("[waitlist count] unexpected error", err);
    return NextResponse.json({ count: 0 }, { status: 200 });
  }
}
