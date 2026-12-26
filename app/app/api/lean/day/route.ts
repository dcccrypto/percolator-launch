/** GET /api/lean/day -> { asOf, markets: { <market>: OwnDay } | null }: 24 h change and line of every market from our own record (lib/engine/index/day.ts). One answer for everybody, from memory. */
import { NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { dayAnswer } from "@/lib/engine/index/day-kept";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";

async function handleGet(): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  const day = await dayAnswer();
  return NextResponse.json(day, { headers: { "Cache-Control": day.markets ? "public, s-maxage=30, stale-while-revalidate=300" : "no-store" } });
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const GET = observed("/api/lean/day", handleGet);
