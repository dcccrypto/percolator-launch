import { NextResponse } from "next/server";
import { getWaitlistServiceSupabase } from "@/lib/waitlist/supabase";
import { SOURCE_CONFIRMED, SOURCE_PENDING, isRowId } from "@/lib/waitlist/mainnet-list";

export const runtime = "nodejs";

/**
 * POST /api/waitlist/confirm { id }
 *
 * The button behind the link in our mail. The id is that row's random id, which
 * only the mail carries. POST, not GET: mail scanners open links by themselves.
 * Pressing it again is fine. Answers 404 for an id that is not on the mainnet list.
 */
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { id?: unknown } | null;
  if (!isRowId(body?.id)) return NextResponse.json({ error: "unknown link" }, { status: 404 });
  try {
    const { data, error } = await getWaitlistServiceSupabase()
      .from("waitlist")
      .update({ source: SOURCE_CONFIRMED })
      .eq("id", body.id)
      .in("source", [SOURCE_PENDING, SOURCE_CONFIRMED])
      .select("id")
      .maybeSingle();
    if (error) throw error;
    if (!data) return NextResponse.json({ error: "unknown link" }, { status: 404 });
    return NextResponse.json({ ok: true });
  } catch (err) {
    console.error("[waitlist confirm] failed", (err as { code?: string })?.code ?? "no code");
    return NextResponse.json({ error: "unavailable" }, { status: 503 });
  }
}
