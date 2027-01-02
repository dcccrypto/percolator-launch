/**
 * POST /api/lean/count { step, ours }: one step of a visitor's way, counted (lib/obs/steps.ts). Of the request nothing is kept but the step's name and whether it is ours.
 * The count goes where our route failures go (lib/obs/report/server.ts), as an "info" line, so it raises no alarm. Off (404) unless LEAN_ERROR_FALLBACK=1.
 * Anything that did not come to a public name (a preview, this Mac) is ours. LEAN_COUNT_HOSTS names the public ones. Anybody can call this: a count can be inflated.
 */
import { NextRequest, NextResponse } from "next/server";
import { noteServer, serverObsOn } from "@/lib/obs/report/server";
import { COUNT_PATH, STEPS, type Step } from "@/lib/obs/steps";
import { sameOrigin } from "../faucet/core";
import { readCapped } from "../feedback/core";

export const dynamic = "force-dynamic";
interface Asked { step?: unknown; ours?: unknown }

const publicHosts = (): string[] => (process.env.LEAN_COUNT_HOSTS || "devnet.percolator.trade").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);

export async function POST(req: NextRequest): Promise<NextResponse> {
  if (!serverObsOn()) return NextResponse.json({ error: "off" }, { status: 404 });
  const host = req.headers.get("host");
  if (!sameOrigin(req.headers.get("origin"), req.headers.get("referer"), host)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const text = await readCapped(req, 80);
  if (text === null) return NextResponse.json({ error: "too large" }, { status: 413 });
  let body: Asked | null = null;
  try { body = JSON.parse(text) as Asked | null; } catch { /* below */ }
  if (!STEPS.includes(body?.step as Step)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const ours = body!.ours === true || !publicHosts().includes(host!.toLowerCase());
  noteServer({ route: COUNT_PATH, level: "info", msg: `step ${body!.step}${ours ? " ours" : ""}` });
  return new NextResponse(null, { status: 204 });
}
