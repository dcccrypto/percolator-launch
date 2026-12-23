/**
 * GET /api/lean/snapshot -> the Lean app's first reads, recorded (lib/engine/snapshot.ts). Lean builds only.
 * Public, no parameters. The CDN keeps an answer for 6 s and serves a stale one for 20 s more while a new one is built, so any number of visitors cost
 * about one set of RPC calls per 6 s instead of ~6 calls each. One build at a time per instance; a failed build is never cached (503, the page falls back
 * to its own reads).
 */
import { NextRequest, NextResponse } from "next/server";
import { isLeanEngine } from "@/lib/engine/config";
import { buildSnapshot } from "@/lib/engine/snapshot-build";
import type { Snapshot } from "@/lib/engine/snapshot";
import { getServerConnection } from "@/lib/server-rpc";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

let inflight: Promise<Snapshot> | null = null;
let last: { at: number; snap: Snapshot } | null = null;
const MEMO_MS = 3_000; // the same instance answering twice within 3 s builds once

async function manifestOf(origin: string): Promise<unknown> {
  const r = await fetch(new URL("/lean-deployment.json", origin), { cache: "no-store" });
  if (!r.ok) throw new Error(`manifest HTTP ${r.status}`);
  return r.json();
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  const now = Date.now();
  try {
    if (last && now - last.at < MEMO_MS) return reply(last.snap);
    inflight ??= (async () => {
      return buildSnapshot({ connect: (wrapFetch) => getServerConnection("confirmed", { disableRetryOnRateLimit: true, wrapFetch }), manifest: await manifestOf(req.nextUrl.origin) });
    })().finally(() => { inflight = null; });
    const snap = await inflight;
    last = { at: Date.now(), snap };
    return reply(snap);
  } catch {
    return NextResponse.json({ error: "snapshot unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

const reply = (snap: Snapshot) => NextResponse.json(snap, { headers: { "Cache-Control": "public, s-maxage=6, stale-while-revalidate=20" } });
