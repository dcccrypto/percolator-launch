/**
 * GET /api/lean/snapshot -> the Lean app's first reads, recorded (lib/engine/snapshot.ts). Lean builds only.
 * Public. `?funds=1` is a file of its own for /stake's first picture (fundsAnswer). `?page=create` adds what that page reads; anything else is the market list. The CDN keeps an answer for 10 s and serves a stale one for 20 s more while a
 * new one is built, so any number of visitors cost about one set of RPC calls per 10 s and page. One build at a time per instance. A read the RPC refuses is asked again for a while; when
 * the build fails or is late, the last good file is served: this instance's, or the one kept where every instance finds it (lib/engine/kept-server.ts), for up to 6 h. A page does not
 * take a number from an old file (it is only looked at, with its age said: lib/engine/look.ts), but it is never left without a list. 503 (never cached) only when there is none at all.
 */
import { NextRequest, NextResponse, after } from "next/server";
import { isLeanEngine, leanDeploymentInline, leanDeploymentUrl } from "@/lib/engine/config";
import { buildSnapshot } from "@/lib/engine/snapshot-build";
import { buildFunds } from "@/lib/engine/stake-first";
import { MAX_TOTAL_AGE_MS, snapshotPage, type BarsFile, type FundsFile, type EarlyRow, type HeadFile, type Snapshot } from "@/lib/engine/snapshot";
import { KEPT_MS, keptKey, keptStore, readKept, writeKept } from "@/lib/engine/kept-server";
import { worthKeeping } from "@/lib/engine/kept";
import { getServerConnection } from "@/lib/server-rpc";
import { clusterAllowsFaucet } from "@/app/api/lean/faucet/core";
import { feedListJson } from "@/lib/feeds/list-json";
import { observed } from "@/lib/obs/report/server";
import { dayAtHand } from "@/lib/engine/index/day-kept";
import { readIds } from "@/lib/feeds/registrar";
import { barsOf } from "@/lib/engine/early-bars";
import { mayReadEarly } from "@/lib/chart-allowance";
import { getClientIp } from "@/lib/get-client-ip";
import { etagOf } from "@/lib/etag";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

const inflight = new Map<string, Promise<Snapshot>>();
const last = new Map<string, { at: number; snap: Snapshot }>();
let queue: Promise<unknown> = Promise.resolve(); // one build at a time: two at once would share reads, and each file must hold all of its own
/** a busy RPC is waited for until this long after the request came in, and the request is answered after ANSWER_MS at the latest (a build may be queued behind two others) */
const WAIT_RPC_MS = 5_000, ANSWER_MS = 7_000; // a page gives the file 8 s
/** a build that hangs holds the ones behind it for this long at most */
const QUEUE_MS = 10_000;
/** a complete file this young lends its answers to the next build: all three pages need the same program scans, which a free RPC limits hardest */
const BASE_MS = 10_000;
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

const hosts = () => ({ vercelUrl: process.env.VERCEL_URL, ownHosts: [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL].filter((h): h is string => !!h) });
async function manifestOf(origin: string): Promise<unknown> {
  const src = manifestSource(origin, { inline: leanDeploymentInline(), url: leanDeploymentUrl(), ...hosts() });
  if (!src) throw new Error("no manifest source");
  if ("inline" in src) return JSON.parse(src.inline);
  const r = await fetch(src.url, { cache: "no-store" });
  if (!r.ok) throw new Error(`manifest HTTP ${r.status}`);
  return r.json();
}

/** the newest first rows any build had: a file built without its list does not take them away */
let kept: Pick<Snapshot, "at" | "rows" | "home"> | null = null;
let keptHeads: Pick<Snapshot, "at" | "heads" | "more" | "first"> | null = null;
export const GET = observed("/api/lean/snapshot", async (req: NextRequest) => {
  const q = req.nextUrl.searchParams, wantRows = q.get("rows") === "1", wantHead = q.get("head"), wantBars = q.get("bars");
  if (wantBars !== null) return barsAnswer(req, wantBars);
  if (q.get("funds") === "1") return fundsAnswer(req);
  const res = await handleGet(req);
  // ?rows=1 the list's first rows alone, ?head=<market> one market for the trade page's frame: a few KB from the same file. A phone has them while the 1 MB file is still on its way
  if ((!wantRows && wantHead === null) || !res.ok) return res;
  const { at, rows, home, heads, more, first } = (await res.json()) as Snapshot;
  const headers = new Headers(res.headers); headers.delete("content-length");
  if (wantRows) {
    if (rows?.length && (!kept || at >= kept.at)) kept = { at, rows, home };
    if (!kept) headers.set("Cache-Control", "no-store");
    return NextResponse.json({ v: 1, ...(kept ?? { at }) }, { headers });
  }
  if (heads && (!keptHeads || at >= keptHeads.at)) keptHeads = { at, heads, more, first };
  const k = wantHead || keptHeads?.first, one = k ? keptHeads?.heads?.[k] ?? keptHeads?.more?.[k] : undefined;
  const file: HeadFile = { v: 1, at: keptHeads?.at ?? at, ...(one ? { head: { k: k!, ...one, ...ownFigures(k!) } } : {}) };
  if (!one) headers.set("Cache-Control", "no-store"); else headers.set("ETag", etagOf(file));
  return NextResponse.json(file, { headers });
});
let keptHist: Pick<Snapshot, "at" | "hist" | "first"> | null = null;
/** where a market's bars come from does not change; the mark that comes with it is only there to refuse the bars of another unit */
const HIST_MS = 10 * 60_000;
/** ?bars=<market>: its newest bars as a drawing (lib/engine/early-bars.ts), a file of its own so that the price never waits for it. Without a market: the one /trade opens on */
async function barsAnswer(req: NextRequest, want: string): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  const has = () => { const age = keptHist ? Date.now() - keptHist.at : Infinity; return want ? age < HIST_MS && !!keptHist!.hist?.[want] : age < MAX_TOTAL_AGE_MS; };
  if (!has()) await handleGet(req); // fills keptHist (reply)
  const asked = want || keptHist?.first, at = asked && Object.hasOwn(keptHist?.hist ?? {}, asked) ? keptHist!.hist![asked] : undefined, k = at ? asked : undefined; // never a word back that is no market
  const urlOf = (path: string) => { const s = manifestSource(req.nextUrl.origin, { url: path, ...hosts() }); return s && "url" in s ? s.url : null; };
  let refused = false; // this caller has had its part: what it gets then is for it alone, and never kept for everybody
  const bars = at ? await barsOf(k!, at, Date.now() - keptHist!.at < MAX_TOTAL_AGE_MS, urlOf, () => { refused = !mayReadEarly(getClientIp(req)); return !refused; }) : null;
  const file: BarsFile = { v: 1, at: Date.now(), ...(k ? { k } : {}), ...bars };
  return NextResponse.json(file, { headers: { "Cache-Control": refused ? "no-store" : bars ? "public, s-maxage=20, stale-while-revalidate=40" : "public, s-maxage=10", ...(!refused && bars ? { ETag: etagOf(file) } : {}) } });
}
/** ?funds=1: the insurance funds for /stake's first picture (lib/engine/stake-first.ts). One build at a time, and one answer serves for FUNDS_MEMO_MS, however often it is asked */
const FUNDS_MEMO_MS = 10_000;
let funds: { got: number; file: FundsFile } | null = null, fundsFlight: Promise<void> | null = null;
async function fundsAnswer(req: NextRequest): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  try {
    if (!funds || Date.now() - funds.got >= FUNDS_MEMO_MS) {
      if (!fundsFlight) {
        // the market list comes with the page file that the same visitor asks for: handleGet builds it once for both
        const build = handleGet(new NextRequest(new URL("/api/lean/snapshot", req.nextUrl.origin))).then(async () => buildFunds({ connect: (wrapFetch) => getServerConnection("confirmed", { disableRetryOnRateLimit: true, wrapFetch }), manifest: await manifestOf(req.nextUrl.origin), base: youngest() }));
        let timer: ReturnType<typeof setTimeout> | undefined;
        // a node that never answers does not hold the next request's build back
        fundsFlight = Promise.race([build, new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("late")), ANSWER_MS); })]).then((file) => { funds = { got: Date.now(), file }; }).finally(() => { clearTimeout(timer); fundsFlight = null; });
      }
      await fundsFlight;
    }
    return NextResponse.json(funds!.file, { headers: { "Cache-Control": "public, s-maxage=10, stale-while-revalidate=10", ETag: etagOf(funds!.file) } });
  } catch (e) {
    console.warn("[funds] not read:", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "funds unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
/** our own 24 h change and line, when at hand (never waited for) */
const ownFigures = (k: string): { c?: string; pts?: string } => {
  const d = dayAtHand()?.[k];
  if (!d) return {};
  const vs = d.line.map((p) => p[1]), min = Math.min(...vs), max = Math.max(...vs), span = d.line[0]?.[0] || 1;
  return {
    ...(d.change24h === null ? {} : { c: pct(d.change24h) }),
    ...(d.line.length > 1 ? { pts: d.line.map(([ago, v]) => `${(100 * (1 - ago / span)).toFixed(1)},${(max > min ? 36 - (32 * (v - min)) / (max - min) : 20).toFixed(1)}`).join(" ") } : {}),
  };
};
const pct = (c: number): string => `${c >= 0 ? "+" : ""}${c.toFixed(2)}%`;

async function handleGet(req: NextRequest): Promise<NextResponse> {
  if (!isLeanEngine()) return NextResponse.json({ error: "not a Lean build" }, { status: 404 });
  const took: Record<string, number> = {}, now = Date.now(), page = snapshotPage(`/${req.nextUrl.searchParams.get("page") ?? ""}`), key = page ?? "", had = last.get(key);
  try {
    if (had && now - had.at < MEMO_MS) return had.snap.partial ? reply(had.snap, SHORT) : reply(had.snap);
    let p = inflight.get(key);
    if (!p) {
      p = queue.then(async () => { took.wait = Date.now() - now; const manifest = await manifestOf(req.nextUrl.origin); took.manifest = Date.now() - now; took.known = last.has(key) ? 1 : 0; return buildSnapshot({ connect: (wrapFetch) => getServerConnection("confirmed", { disableRetryOnRateLimit: true, wrapFetch }), manifest, page, deadline: now + WAIT_RPC_MS, feeds: feedsNow, base: youngest(), ahead: Object.keys(last.get(key)?.snap.entries ?? {}), took: (part, ms) => { took[part] = ms; } }); });
      const done = p.catch(() => {}); // never an unhandled rejection
      queue = queue.then(() => Promise.race([done, new Promise((r) => setTimeout(r, QUEUE_MS))]));
      inflight.set(key, p);
      p.then((snap) => {
        // a partial file does not push out a complete one, and a file without one market that trades does not push out a list
        const had = last.get(key)?.snap;
        if ((!snap.partial || !fresh(had)) && (worthKeeping(snap) || !had || !worthKeeping(had))) last.set(key, { at: Date.now(), snap });
      }).catch(() => {}).finally(() => inflight.delete(key)); // also when its request was answered before it was done
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("late")), ANSWER_MS); });
    const snap = await Promise.race([p, late]).finally(() => clearTimeout(timer));
    if (worthKeeping(snap)) later(() => writeKept(keptKey(key), snap));
    if (!snap.partial) { const r = reply(snap); took.all = Date.now() - now; r.headers.set("Server-Timing", Object.entries(took).map(([k, v]) => `${k};dur=${v}`).join(", ")); return r; } // where the time of a new file went
    const whole = last.get(key)?.snap; // a file with holes makes every visitor ask for the rest: the last complete one instead, or this one for a short time only
    return reply(fresh(whole) && !whole!.partial ? whole! : snap, SHORT);
  } catch {
    const old = last.get(key)?.snap;
    if (fresh(old)) return reply(old!, SHORT);
    // no new file: the newest list anyone kept. The very last resort is no list at all
    const own = old && worthKeeping(old) && Date.now() - old.at < KEPT_MS ? old : null, shared = await readKept(keptKey(key));
    const best = shared && (!own || shared.at > own.at) ? shared : own;
    if (best) { const r = reply(best, SHORT); r.headers.set("X-Lean-Kept", shared === best ? keptStore() : "memory"); return r; }
    return NextResponse.json({ error: "snapshot unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

/** after the answer has gone out, where the platform allows it; else beside it */
const later = (work: () => Promise<void>): void => { try { after(work); } catch { void work(); } };

/** which markets are token markets; a deployment without them has no list */
const feedsNow = async () => { const ids = readIds(); return ids && clusterAllowsFaucet() ? feedListJson(getServerConnection(), ids) : null; };
/** the newest complete file of any page, if it is young enough to lend its answers */
const youngest = (): Snapshot | null => [...last.values()].map((l) => l.snap).filter((s) => !s.partial && Date.now() - s.at < BASE_MS).sort((a, b) => b.at - a.at)[0] ?? null;
/** a page still accepts it */
const fresh = (s: Snapshot | undefined): boolean => !!s && Date.now() - s.at < MAX_TOTAL_AGE_MS;
/** for an answer that is not the newest complete file: ask again soon */
const SHORT = "public, s-maxage=5";
// stale-if-error: when the function fails altogether the CDN keeps serving its last answer; a page reads from it only while its reads are younger than MAX_TOTAL_AGE_MS, and after that only looks
const reply = (snap: Snapshot, cache = "public, s-maxage=10, stale-while-revalidate=20, stale-if-error=21600") => {
  const { hist, ...file } = snap;
  if (hist && (!keptHist || snap.at >= keptHist.at)) keptHist = { at: snap.at, hist, first: snap.first };
  return NextResponse.json(withDay(file), { headers: { "Cache-Control": cache } });
};
/** the first rows carry our own 24 h change when it is at hand; the file is never held back for it */
const withDay = (snap: Snapshot): Snapshot => {
  const day = snap.rows ? dayAtHand() : null;
  if (!day) return snap;
  const change = (r: EarlyRow): EarlyRow => { const c = day[r.k]?.change24h; return c === null || c === undefined ? r : { ...r, c: pct(c) }; };
  return { ...snap, rows: snap.rows!.map(change), home: snap.home?.map(change) };
};
