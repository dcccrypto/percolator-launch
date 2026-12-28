/** POST /api/lean/feedback: see core.ts. */
import { NextRequest, NextResponse } from "next/server";
import { getClientIp } from "@/lib/get-client-ip";
import { sameOrigin } from "../faucet/core";
import { MAX_BODY, cleanFeedback, feedbackLimitOk, feedbackNotSent, readCapped, webhookBody, webhookUrl } from "./core";
import { observed } from "@/lib/obs/report/server";

export const dynamic = "force-dynamic";

async function handlePost(req: NextRequest): Promise<NextResponse> {
  const hook = webhookUrl();
  if (!hook) return NextResponse.json({ error: "Feedback is off right now." }, { status: 503 });
  if (!sameOrigin(req.headers.get("origin"), req.headers.get("referer"), req.headers.get("host"))) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const text = await readCapped(req, MAX_BODY);
  if (text === null) return NextResponse.json({ error: "That message is too long." }, { status: 413 });
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const f = cleanFeedback(raw);
  if (!f) return NextResponse.json({ error: "Write at least a few words." }, { status: 400 });
  const ip = getClientIp(req), caller = ip === "unknown" ? null : ip, at = Date.now();
  if (!feedbackLimitOk(caller, at)) return NextResponse.json({ error: "Too many messages for now. Try again later." }, { status: 429 });
  console.log("[lean-feedback]", JSON.stringify({ kind: f.kind, page: f.page, wallet: f.wallet ? `${f.wallet.slice(0, 4)}…` : "", len: f.message.length }));
  try {
    const r = await fetch(hook, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(webhookBody(f, process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "")), signal: AbortSignal.timeout(8000) });
    if (!r.ok) { feedbackNotSent(caller, at); console.error("[lean-feedback] webhook answered", r.status); return NextResponse.json({ error: "Could not send it. Please try again." }, { status: 502 }); }
  } catch { feedbackNotSent(caller, at); console.error("[lean-feedback] webhook unreachable"); return NextResponse.json({ error: "Could not send it. Please try again." }, { status: 502 }); }
  return NextResponse.json({ ok: true });
}

// every refusal and failure of this route is recorded (lib/obs/report/server.ts)
export const POST = observed("/api/lean/feedback", handlePost);
