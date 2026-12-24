/**
 * POST /api/lean/client-error { kind, message, stack, page, release? }: browser errors while Sentry is unavailable.
 * One log line ("[lean-client-error]", visible in the Vercel logs) and, if LEAN_ERROR_WEBHOOK is set, a rate-limited ops Discord message.
 * Off (404) unless LEAN_ERROR_FALLBACK=1. Same-origin only, 4 KB cap, scrubbed again here, no address / IP / cookie stored or forwarded.
 */
import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/get-client-ip";
import { MAX_REPORT_BODY, cleanReport, scrubClientText } from "@/lib/obs/client-error";
import { sameOrigin } from "../faucet/core";
import { readCapped } from "../feedback/core";
import { discordLimitOk, enabled, errorWebhook, logLimitOk, webhookBody } from "./core";

export const dynamic = "force-dynamic";
const quiet = () => new NextResponse(null, { status: 204 });

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!enabled()) return NextResponse.json({ error: "off" }, { status: 404 });
  if (!sameOrigin(req.headers.get("origin"), req.headers.get("referer"), req.headers.get("host"))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const text = await readCapped(req, MAX_REPORT_BODY);
  if (text === null) return NextResponse.json({ error: "too large" }, { status: 413 });
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const rep = cleanReport(raw);
  if (!rep) return quiet(); // noise or unusable: accepted, dropped
  const ip = getClientIp(req);
  if (!logLimitOk(ip === "unknown" ? null : ip)) return NextResponse.json({ error: "slow down" }, { status: 429 });
  const release = scrubClientText((raw as { release?: unknown }).release, 40);
  console.error("[lean-client-error]", JSON.stringify({ ...rep, release }));
  const hook = errorWebhook();
  if (hook && discordLimitOk(rep)) {
    try { await fetch(hook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(webhookBody(rep, release)), signal: AbortSignal.timeout(5000) }); }
    catch { console.error("[lean-client-error] webhook unreachable"); }
  }
  return quiet();
}
