/**
 * GET /api/lean/snapshot -> the Lean app's first reads, recorded (lib/engine/snapshot.ts). Lean builds only.
 * Public. `?page=create|earn` adds what those pages read; anything else is the market list. The CDN keeps an answer for 10 s and serves a stale one for 20 s more while a
 * new one is built, so any number of visitors cost about one set of RPC calls per 10 s and page. One build at a time per instance. A read the RPC refuses is asked again for a while; when
 * the build fails or is late, the last good file is served while a page still accepts it, then 503 (never cached; the page falls back to its own reads).
 */
import { NextRequest, NextResponse } from "next/server";
import { isLeanEngine, leanDeploymentInline, leanDeploymentUrl } from "@/lib/engine/config";
import { buildSnapshot } from "@/lib/engine/snapshot-build";
import { MAX_TOTAL_AGE_MS, snapshotPage, type Snapshot } from "@/lib/engine/snapshot";
import { getServerConnection } from "@/lib/server-rpc";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

const inflight = new Map<string, Promise<Snapshot>>();
const last = new Map<string, { at: number; snap: Snapshot }>();
let queue: Promise<unknown> = Promise.resolve(); // one build at a time: two at once would share reads, and each file must hold all of its own
/** a busy RPC is waited for until this long after the request came in, and the request is answered after ANSWER_MS at the latest (a build may be queued behind two others) */
const WAIT_RPC_MS = 6_000, ANSWER_MS = 9_000;
const MEMO_MS = 3_000; // the same instance answering twice within 3 s builds once

// The manifest comes from the build's own config, never from a request-supplied host: inline JSON first, then the configured URL. A relative URL
// (the usual "/lean-deployment.json") is resolved against the request origin only when that host is one of ours, else against this deployment's own URL.
const OWN_HOST = /^(devnet\.percolator\.trade|localhost(:\d+)?|127\.0\.0\.1(:\d+)?)$/;
export function manifestSource(reqOrigin: string, env: { inline?: string; url?: string; vercelUrl?: string; ownHosts?: string[] }): { inline: string } | { url: string } | null {
  if (env.inline) return { inline: env.inline };
  if (!env.url) return null;
  let abs: URL;
  try {
    abs = new URL(env.url);
  } catch {
    let base: URL | null = null;
    try { const o = new URL(reqOrigin); if (OWN_HOST.test(o.host) || (env.ownHosts ?? []).includes(o.host)) base = o; } catch { /* ignore */ }
    if (!base && env.vercelUrl) base = new URL(`https://${env.vercelUrl}`);
    if (!base) return null;
    abs = new URL(env.url, base);
  }
  return { url: abs.toString() };
}

async function manifestOf(origin: string): Promise<unknown> {
  const src = manifestSource(origin, { inline: leanDeploymentInline(), url: leanDeploymentUrl(), vercelUrl: process.env.VERCEL_URL, ownHosts: [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].filter((h): h is string => !!h) });
  if (!src) throw new Error("no manifest source");
  if ("inline" in src) return JSON.parse(src.inline);
  const r = await fetch(src.url, { cache: "no-store" });
  if (!r.ok) throw new Error(`manifest HTTP ${r.status}`);
  return r.json();
}

export async function GET(req: NextRequest): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  const now = Date.now(), page = snapshotPage(`/${req.nextUrl.searchParams.get("page") ?? ""}`), key = page ?? "", had = last.get(key);
  try {
    if (had && now - had.at < MEMO_MS) return reply(had.snap);
    let p = inflight.get(key);
    if (!p) {
      p = queue.catch(() => {}).then(async () => buildSnapshot({ connect: (wrapFetch) => getServerConnection("confirmed", { disableRetryOnRateLimit: true, wrapFetch }), manifest: await manifestOf(req.nextUrl.origin), page, deadline: now + WAIT_RPC_MS }));
      queue = p;
      inflight.set(key, p);
      p.then((snap) => { if (!snap.partial || !fresh(last.get(key)?.snap)) last.set(key, { at: Date.now(), snap }); }).catch(() => {}).finally(() => inflight.delete(key)); // also when its request was answered before it was done
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("late")), ANSWER_MS); });
    const snap = await Promise.race([p, late]).finally(() => clearTimeout(timer));
    if (!snap.partial) return reply(snap);
    const whole = last.get(key)?.snap; // a file with holes makes every visitor ask for the rest: the last complete one instead, or this one for a short time only
    return reply(fresh(whole) && !whole!.partial ? whole! : snap, SHORT);
  } catch {
    const old = last.get(key)?.snap;
    if (fresh(old)) return reply(old!, SHORT);
    return NextResponse.json({ error: "snapshot unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

/** a page still accepts it */
const fresh = (s: Snapshot | undefined): boolean => !!s && Date.now() - s.at < MAX_TOTAL_AGE_MS;
/** for an answer that is not the newest complete file: ask again soon */
const SHORT = "public, s-maxage=3";
// stale-if-error: when a new file cannot be built the CDN keeps serving the last one; a page refuses it once its reads are MAX_TOTAL_AGE_MS old
const reply = (snap: Snapshot, cache = "public, s-maxage=10, stale-while-revalidate=20, stale-if-error=30") => NextResponse.json(snap, { headers: { "Cache-Control": cache } });
