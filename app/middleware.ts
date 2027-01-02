// ── Proxy (formerly middleware.ts) ───────────────────────────────────────────
// Next 16 renamed the `middleware` file convention to `proxy`, and a `proxy.ts`
// file ALWAYS runs on the Node.js runtime (never the Edge runtime). We migrated
// middleware.ts → proxy.ts specifically to leave the Edge runtime:
//
//   The Edge middleware bundle co-bundled @sentry/nextjs's edge build (pulled in
//   via instrumentation.ts) and a shared "[root-of-the-server]" chunk that also
//   carries this file's `@/lib/blocklist` import. Vercel's deploy-time Edge
//   validator ("Deploying outputs") rejected the Node-referencing code in that
//   shared chunk and mis-attributed it to the userland import it could name:
//     The Edge Function "middleware" is referencing unsupported modules:
//       - @/lib/blocklist
//   Running as a Node proxy removes the Edge Function entirely, so that
//   validation cannot run against this code. All APIs used below (NextResponse,
//   @upstash/* REST clients, Web Crypto `crypto.getRandomValues`, `btoa`,
//   `process.env`) are Node-runtime-native, so behavior is preserved 1:1.
//
// The proxy still runs before the Next.js router (same as middleware did), so
// the rate-limiting, blocklist, redirect, and CSP-nonce guarantees are intact.
// NOTE: `proxy.ts` must export a `proxy` (or default) function; a route-segment
// `export const runtime = ...` is NOT allowed (proxy is always Node.js).
import { leanIndexerConnectSrc } from "@/lib/lean-indexer-csp";
import { orderServersConnectSrc } from "@/lib/order-servers-csp";
import { isBetaGateBlockedPath, isBetaGateEnabled } from "@/lib/v22/beta-gate-flag";
import { isMoveFlowEnabled } from "@/lib/v21/move/flag";
import { sentryConnectSrc } from "@/lib/obs/sentry-csp";
import { beaconConnectSrc } from "@/lib/obs/report/csp";
import { noteServer, visitOf } from "@/lib/obs/report/server";
import { priceWsConnectSrc } from "@/lib/price-ws-csp";
import { resolveServerLiveWsUrl, resolveServerPriceWsUrl } from "@/lib/price-ws-url";
import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { Ratelimit } from "@upstash/ratelimit";
import { askStore, limitStore, STORE_TIMEOUT_MS } from "@/lib/limit-store";
import { BLOCKED_SLAB_ADDRESSES } from "@/lib/blocklist-edge";
import { parseBlocklist, isIpBlocked } from "@/lib/ip-blocklist";
import { gateDecision, LOCKED_PATH, SESSION_COOKIE } from "@/lib/playground-gate";
import { gateEnabled } from "@/lib/playground-access";
import { isLeanEngine } from "@/lib/engine/config";
import { notServed } from "@/lib/served-routes";
import { normalizeAddress } from "@/lib/chart/ws-guards";
import { trustedProxyDepth } from "@/lib/trusted-proxy-depth";
import { resolveClientIp } from "@/lib/middleware-client-ip";

// ── Rate limiter configuration ───────────────────────────────────────────────
// Two tiers: RPC proxy gets a higher limit since Solana web3.js generates many calls per page load.
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 120;         // General API endpoints
const RPC_RATE_LIMIT_MAX = 1_200;   // /api/rpc — a wallet's pages make about 40 calls a minute and 30 people may share one address. The route's own limit (200 per 10 s) is this rate too

// ── Upstash Redis distributed rate limiter (GH#1213) ─────────────────────────
// Primary: Upstash Redis + @upstash/ratelimit — globally consistent across
//          Vercel serverless instances (uses REST API, Edge Runtime compatible).
// Fallback: in-memory sliding window — for local dev / CI / when Redis is unconfigured.
//
// The previous pure in-memory Map approach was per-instance: on Vercel each cold
// start resets counters independently, so an attacker distributing requests across
// instances could bypass the limit entirely. Upstash Redis solves this.
let _generalLimiter: Ratelimit | null = null;
let _rpcLimiter: Ratelimit | null = null;
let _limitersInitialized = false;

function getUpstashLimiters(): { general: Ratelimit | null; rpc: Ratelimit | null } {
  if (_limitersInitialized) return { general: _generalLimiter, rpc: _rpcLimiter };
  _limitersInitialized = true;

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    // GH#2341: unconfigured Upstash silently degrades to the per-instance
    // in-memory limiter below, which on Vercel is not really a rate limit —
    // every cold start gets its own budget, so an attacker spreading requests
    // across instances bypasses it entirely.
    //
    // The init-FAILURE branch already logged in production; MISSING env vars
    // returned quietly, which is the more likely way to end up here (a fresh
    // deployment, or a preview promoted to prod without the vars set). So the
    // case that actually happens was the one that said nothing.
    //
    // Logged rather than thrown: middleware runs on every request, and failing
    // closed here would take the whole site down over a rate limiter. That
    // trade is deliberate, and is exactly why it has to be loud.
    if (process.env.NODE_ENV === "production") {
      console.error(
        "[RateLimit] ERROR: UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN are unset in " +
          "production — falling back to the PER-INSTANCE in-memory limiter. Distributed rate " +
          "limiting is NOT in effect and limits can be bypassed across serverless instances.",
      );
    }
    return { general: null, rpc: null };
  }

  try {
    const redis = limitStore(url, token);
    _generalLimiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(RATE_LIMIT_MAX, "60 s"),
      prefix: "rl:api",
      analytics: false,
      timeout: STORE_TIMEOUT_MS,
    });
    _rpcLimiter = new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(RPC_RATE_LIMIT_MAX, "60 s"),
      prefix: "rl:rpc",
      analytics: false,
      timeout: STORE_TIMEOUT_MS,
    });
  } catch (err) {
    // Redis init error — fall through to in-memory
    if (process.env.NODE_ENV === "production") {
      console.error("[RateLimit] ERROR: Upstash Redis initialization failed:", err);
    }
    _generalLimiter = null;
    _rpcLimiter = null;
  }

  return { general: _generalLimiter, rpc: _rpcLimiter };
}

// ── In-memory fallback (per-instance) ────────────────────────────────────────
// Used when Upstash is unconfigured (local dev / CI) or if Redis throws.
// NOTE: This is per-isolate only — it does NOT share state across Vercel Edge
// instances.  For reliable distributed enforcement, configure Upstash Redis
// via UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN env vars.
const rateLimitMap = new Map<string, { count: number; resetAt: number }>();
const rpcRateLimitMap = new Map<string, { count: number; resetAt: number }>();
/** token pictures: a market list asks for one per row, so they have their own count and do not use up the page's other calls */
const iconRateLimitMap = new Map<string, { count: number; resetAt: number }>();
const ICON_RATE_LIMIT_MAX = 600;
/**
 * Reads that are the same for everybody (the market list's file and the public figures beside it, all cached) do not use up a visitor's other calls. Many people share one internet
 * address (an office, a home, a phone network): a page asks for them at load and then every 15 to 60 s, and for the list file every 2 to 5 s while reads fail. 30 such pages at their
 * worst make about 1,500 a minute. Price charts have a count of their own: they cost an outside service more.
 */
const sharedRateLimitMap = new Map<string, { count: number; resetAt: number }>();
const SHARED_RATE_LIMIT_MAX = 3_000;
const chartRateLimitMap = new Map<string, { count: number; resetAt: number }>();
const CHART_RATE_LIMIT_MAX = 600;
const SHARED_READS = new Set(["/api/lean/snapshot", "/api/lean/index-stats", "/api/lean/day", "/api/lean/qualifying", "/api/lean/feeds", "/api/incident", "/api/live-config", "/api/live-price"]);
type OwnCount = "icon" | "shared" | "chart";
const OWN_COUNTS = { icon: { map: iconRateLimitMap, max: ICON_RATE_LIMIT_MAX }, shared: { map: sharedRateLimitMap, max: SHARED_RATE_LIMIT_MAX }, chart: { map: chartRateLimitMap, max: CHART_RATE_LIMIT_MAX } } as const;

/** which count of its own a call has; none = the general one (or the RPC's) */
function ownCount(method: string, url: URL): OwnCount | undefined {
  const path = url.pathname, reads = method === "GET" || method === "HEAD";
  if (path.startsWith("/api/lean/token-icon/")) return "icon";
  if (path.startsWith("/api/chart/") || path.startsWith("/api/lean/candles/")) return "chart";
  // /api/lean/feeds?mint= asks about one token: the caller's own question
  return reads && SHARED_READS.has(path) && !url.searchParams.has("mint") ? "shared" : undefined;
}

function _getInMemoryRateLimit(ip: string, isRpc: boolean, own?: OwnCount): { allowed: boolean; remaining: number; reset: number } {
  const now = Date.now();
  const map = own ? OWN_COUNTS[own].map : isRpc ? rpcRateLimitMap : rateLimitMap;
  const max = own ? OWN_COUNTS[own].max : isRpc ? RPC_RATE_LIMIT_MAX : RATE_LIMIT_MAX;

  let entry = map.get(ip);
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    map.set(ip, entry);
  }
  entry.count++;

  // Probabilistic GC to avoid unbounded map growth
  if (Math.random() < 0.001) {
    for (const [key, val] of map) {
      if (now > val.resetAt) map.delete(key);
    }
  }

  // FIX(GH#1245): use strict inequality so request #max is the last ALLOWED
  // one (not the first blocked one).  Previously `remaining = max - count`
  // meant count=max → remaining=0 → `remaining <= 0` blocked that request,
  // allowing only max-1 requests through instead of max.
  const allowed = entry.count <= max;
  return {
    allowed,
    remaining: Math.max(0, max - entry.count),
    reset: Math.ceil((entry.resetAt - now) / 1000),
  };
}

async function getRateLimit(
  ip: string,
  isRpc: boolean = false,
): Promise<{ allowed: boolean; remaining: number; reset: number }> {
  const { general, rpc } = getUpstashLimiters();
  const limiter = isRpc ? rpc : general;

  if (limiter) {
    try {
      const { success, remaining, reset } = await askStore(() => limiter.limit(ip));
      // FIX(GH#1245): use `success` (the boolean Upstash provides) to drive
      // the allow/block decision — NOT `remaining`.  When success=true and
      // remaining=0 (the last allowed request), the old code returned
      // remaining=0 and the `remaining <= 0` guard incorrectly blocked it.
      return {
        allowed: success,
        remaining: Math.max(0, remaining),
        reset: Math.max(0, Math.ceil((reset - Date.now()) / 1000)),
      };
    } catch (err) {
      // Redis request failed — degrade gracefully to in-memory
      if (process.env.NODE_ENV === "production") {
        console.error("[RateLimit] ERROR: Upstash Redis request failed, falling back to in-memory rate limiting:", err);
      }
    }
  } else {
    if (process.env.NODE_ENV === "production") {
      console.warn("[RateLimit] WARNING: Upstash Redis is not configured. Falling back to in-memory rate limiting in production!");
    }
  }

  return _getInMemoryRateLimit(ip, isRpc);
}

// ── IP Blocklist ────────────────────────────────────────────────────────────
// Parsed once at module load (Edge Runtime: module is re-evaluated per region,
// not per request, so this is effectively a startup cost).
// Configure via IP_BLOCKLIST env var: comma-separated addresses and/or CIDRs,
// IPv4 or IPv6 (any prefix 0-32 for v4, 0-128 for v6).
// Example (Railway): IP_BLOCKLIST=88.97.223.158,10.0.0.0/8,2001:db8::1,2001:db8::/32
const _rawBlocklist = (process.env.IP_BLOCKLIST ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// GH#2486: this was an inline IPv4-only parser. `_ipToInt` returned -1 for
// anything without four dotted octets, which meant (a) an IPv6 CIDR entry was
// silently DROPPED at parse time so no IPv6 range could be banned, and (b) a
// bare IPv6 entry survived but was matched by literal string equality — so
// banning "2001:db8::1" missed the same host written as
// "2001:0db8:0000:...:0001", "2001:DB8::1", or "[2001:db8::1]:443".
// lib/ip-blocklist parses both families to bytes and compares bytes.
// Invalid entries are now logged rather than dropped in silence — a typo'd
// rule reading as "protected" is what kept this invisible.
const _blocklist = parseBlocklist(_rawBlocklist, (entry, reason) => {
  console.warn(`[middleware] IP_BLOCKLIST: ignoring "${entry}" — ${reason}`);
});
// #3483: at depth 0 (no proxy) the client IP resolves to "unknown", which matches no entry,
// so a configured blocklist cannot apply. Say so instead of looking protected.
if (_blocklist.length > 0 && trustedProxyDepth() === 0) {
  console.warn("[middleware] IP_BLOCKLIST is set but TRUSTED_PROXY_DEPTH=0: the blocklist cannot match any request.");
}

// ── Slab blocklist (GH#1363, GH#1390) ────────────────────────────────────────
// next.config.ts rewrites /api/funding/:slab, /api/open-interest/:slab, and
// /api/insurance/:slab → Railway BEFORE Next.js route handlers run, so the
// BLOCKED_SLAB_ADDRESSES check in route.ts is dead code for those paths.
// This guard lives in middleware (which runs pre-rewrite) and returns 404
// early — preventing blocked/corrupt slabs from ever reaching Railway (which
// returns 500 for them).
//
// Evaluated once at module load (Edge Runtime cold start), not per request.
// GH#1539: BLOCKED_SLAB_ADDRESSES already includes BLOCKED_MARKET_ADDRESSES entries
// (via lib/blocklist.ts unified set). No manual re-parse needed here.
const _blockedFundingSlabSet: ReadonlySet<string> = BLOCKED_SLAB_ADDRESSES;
// Matches /api/funding/<slab> and /api/funding/<slab>/history
const _fundingSlabRe = /^\/api\/funding\/([^/]+)(\/history)?$/;
// Matches /api/open-interest/<slab> (GH#1390)
const _openInterestSlabRe = /^\/api\/open-interest\/([^/]+)$/;
// Matches /api/insurance/<slab> (GH#1390)
const _insuranceSlabRe = /^\/api\/insurance\/([^/]+)$/;
// All proxied-route regexes that require slab blocklist checks (GH#1363, GH#1390)
const _slabRouteRegexes = [
  _fundingSlabRe,
  _openInterestSlabRe,
  _insuranceSlabRe,
] as const;
/** Returns the blocked slab address if `pathname` matches a guarded route and the slab is blocked. */
function _blockedSlabFromPath(pathname: string): string | null {
  for (const re of _slabRouteRegexes) {
    const m = re.exec(pathname);
    const slab = m?.[1];
    if (slab && _blockedFundingSlabSet.has(slab)) return slab;
  }
  return null;
}

// ── /markets/:slab → /trade/:slab permanent redirect (GH#1558) ───────────────
// next.config.ts redirects are processed by the Next.js router, but when an RSC
// hits BAILOUT_TO_CLIENT_SIDE_RENDERING the redirect is swallowed by the JS
// navigation layer and the HTTP response comes back as 200 (not 308).
// The proxy runs before the Next.js router, so it is guaranteed to
// emit the correct 308 status code for all clients (curl, crawlers, JS-disabled).
// This is belt-and-suspenders alongside the next.config.ts entry (kept for dev).
const _marketsSlabRe = /^\/markets\/([^/]+)\/?$/;

/** Paths blocked during mainnet beta — devnet-only faucets and internal pages */
const MAINNET_BETA_BLOCKED_PATHS = [
  "/devnet-mint", "/faucet", "/openclaw", "/pitch",
];


// ── Hostname routing (waitlist pivot 2026-05-08) ─────────────────────────────
// The Vercel project hosts three logical surfaces on the same Next.js app:
//   - mainnet.percolatorlaunch.com  : full trading frontend (existing app)
//   - percolator.trade              : waitlist landing + /pitch only
//   - percolatorlaunch.com (apex)   : 301 redirect to percolator.trade
//
// This block runs FIRST, before all other middleware logic, so non-waitlist
// hostnames continue to behave exactly as before.
const WAITLIST_HOSTS = new Set(["percolator.trade"]);
const REDIRECT_HOSTS = new Set([
  // www.percolator.trade canonicalizes to apex (SEO)
  "www.percolator.trade",
  "percolatorlaunch.com",
  "www.percolatorlaunch.com",
]);
// ── Old playground host → play.percolator.trade (issue #2862) ────────────────
// Privy runs in server-cookie mode; its `privy-session` cookie is
// Domain=percolator.trade and can never be visible on *.vercel.app, so every
// login there is torn down by the SDK (see ledger/privy-logout-loop-rootcause-2026-10-02.md).
// The old production alias still serves the full app, so send everyone to the
// real host. Only the exact production aliases are matched: preview deployments
// (*-khubair-nasirs-projects.vercel.app) and localhost are untouched.
const OLD_PLAYGROUND_HOSTS = new Set([
  "percolator-playground.vercel.app",
  "www.percolator-playground.vercel.app",
]);
const PLAYGROUND_CANONICAL_ORIGIN = "https://play.percolator.trade";
/** the same page on another host of ours. Set part by part: as one text, a path that starts with "//" would name the host itself */
function onHost(origin: string, at: { pathname: string; search: string }): URL {
  const to = new URL(origin);
  to.pathname = at.pathname.replace(/^[/\\]+/, "/"); to.search = at.search;
  return to;
}
// Fetched from the old host by things that are not browser sessions and must
// keep resolving there: Sim-USDC on-chain metadata URI (wallets/explorers),
// well-known files, and the cookie-less server-to-server routes the gate also
// exempts (uptime monitor, keeper/ops signers). Redirecting those would break
// callers that do not follow redirects.
const OLD_HOST_PASSTHROUGH_PREFIXES = ["/token-metadata/", "/.well-known/"];
const OLD_HOST_PASSTHROUGH_API: ReadonlyArray<{ method: string; re: RegExp }> = [
  { method: "GET", re: /^\/api\/health\/?$/ },
  { method: "GET", re: /^\/api\/playground\/registered-markets\/?$/ },
  { method: "PATCH", re: /^\/api\/markets\/[1-9A-HJ-NP-Za-km-z]{32,44}\/?$/ },
  { method: "POST", re: /^\/api\/oracle-keeper\/register\/?$/ },
];
function isOldHostPassthrough(pathname: string, method: string): boolean {
  if (OLD_HOST_PASSTHROUGH_PREFIXES.some((p) => pathname.startsWith(p))) return true;
  const m = method.toUpperCase();
  return OLD_HOST_PASSTHROUGH_API.some(
    (e) => (e.method === m || (m === "HEAD" && e.method === "GET")) && e.re.test(pathname),
  );
}

// Paths that ARE allowed on the waitlist host (percolator.trade). Anything else
// → redirect to /waitlist. Trading-product surfaces (markets, dashboard,
// portfolio, wallet, trade, create, stake, devnet-mint, faucet) stay blocked
// here — they continue to live on mainnet.percolatorlaunch.com.
const WAITLIST_HOST_ALLOWED_PREFIXES = [
  "/waitlist",
  "/admin",        // operator dashboard (waitlist leaderboard + tiers, oracle admin, bug review)
  "/r",            // referral-link landings (/r/<code>)
  "/pitch",        // investor-facing deck (still accessible, just not linked from nav)
  "/pitch-2",      // 10-slide narration variant for 2-min pitch video
  "/demo-shots",   // launcher page for capturing pitch screenshots from the real UI
  "/create",       // real create-market wizard; reached from /demo-shots
  "/trade",        // real trade UI; reached from /demo-shots with ?mock=1
  "/guide",        // developer guide
  "/developers",
  "/join",         // community/applications
  "/report-bug",
  "/bugs",         // community-submitted bug list
  "/agents",
  "/leaderboard",
  "/openclaw",
];
// Crawler-facing metadata routes (Next.js file conventions + static SEO files).
// These have no file extension (or a non-asset one like .xml/.txt) so they'd
// otherwise fall through to the /waitlist redirect, which made social unfurls
// (og:image / twitter:image) return the waitlist HTML instead of the PNG, and
// broke robots.txt / sitemap.xml for search crawlers.
const WAITLIST_HOST_ALLOWED_METADATA_ROUTES = new Set([
  "/opengraph-image",
  "/twitter-image",
  "/robots.txt",
  "/sitemap.xml",
]);
function isAllowedOnWaitlistHost(pathname: string): boolean {
  if (pathname === "/") return true;
  if (pathname.startsWith("/api/")) return true;
  if (pathname.startsWith("/_next/")) return true;
  // Vercel Web Analytics beacons (/_vercel/insights/*). Without this they'd
  // 302 to /waitlist and no analytics would be recorded on the waitlist host.
  if (pathname.startsWith("/_vercel/")) return true;
  if (WAITLIST_HOST_ALLOWED_METADATA_ROUTES.has(pathname)) return true;
  if (/\.(?:svg|png|jpg|jpeg|gif|webp|ico|css|js|woff2?|ttf|map)$/i.test(pathname)) return true;
  for (const p of WAITLIST_HOST_ALLOWED_PREFIXES) {
    if (pathname === p || pathname.startsWith(p + "/")) return true;
  }
  return false;
}

/**
 * Error reports are counted apart from everything else, so that a page that is failing does not use up the calls it needs to recover.
 * Per instance only, like the in-memory counts below; the route has its own caps as well (api/lean/client-error/core.ts).
 */
const REPORT_PATH = "/api/lean/client-error";
const REPORT_RATE_LIMIT_MAX = 120;
const reportRateLimitMap = new Map<string, { count: number; resetAt: number }>();
function reportGate(ip: string): NextResponse {
  const now = Date.now();
  let entry = reportRateLimitMap.get(ip);
  if (!entry || now > entry.resetAt) {
    if (reportRateLimitMap.size > 5_000) reportRateLimitMap.clear();
    entry = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS };
    reportRateLimitMap.set(ip, entry);
  }
  const response = ++entry.count > REPORT_RATE_LIMIT_MAX
    ? new NextResponse(null, { status: 429, headers: { "Retry-After": String(Math.ceil((entry.resetAt - now) / 1000)) } })
    : NextResponse.next();
  addSecurityHeaders(response);
  return response;
}

export async function middleware(request: NextRequest, event?: { waitUntil(p: Promise<unknown>): void }) {
  // ── Hostname routing ───────────────────────────────────────────────────────
  const host = (request.headers.get("host") || request.nextUrl.hostname || "").toLowerCase().split(":")[0];

  // Old playground host → canonical host. FIRST, so it runs before the waitlist
  // gate: old-host visitors must not be handed a gate redirect/cookie there.
  if (OLD_PLAYGROUND_HOSTS.has(host) && !isOldHostPassthrough(request.nextUrl.pathname, request.method)) {
    const target = onHost(PLAYGROUND_CANONICAL_ORIGIN, request.nextUrl);
    const res = NextResponse.redirect(target, { status: 308 });
    res.headers.set("Cache-Control", "no-store");
    return res;
  }

  // Apex/www redirect: percolatorlaunch.com → percolator.trade (path-preserving 301)
  if (REDIRECT_HOSTS.has(host)) {
    const target = onHost("https://percolator.trade", request.nextUrl);
    return NextResponse.redirect(target, { status: 301 });
  }

  // Waitlist host: rewrite root to /waitlist, redirect everything non-allowed to /waitlist
  if (WAITLIST_HOSTS.has(host)) {
    const path = request.nextUrl.pathname;
    if (path === "/") {
      const url = request.nextUrl.clone();
      url.pathname = "/waitlist";
      return NextResponse.rewrite(url);
    }
    if (!isAllowedOnWaitlistHost(path)) {
      const url = request.nextUrl.clone();
      url.pathname = "/waitlist";
      url.search = "";
      return NextResponse.redirect(url, { status: 302 });
    }
    // Allowed path on waitlist host — fall through to existing middleware logic
  }

  // ── Mainnet beta: block pages not available yet ────────────────────────────
  const isMainnet = process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() === "mainnet";
  if (isMainnet) {
    const path = request.nextUrl.pathname;
    if (MAINNET_BETA_BLOCKED_PATHS.some((p) => path === p || path.startsWith(p + "/"))) {
      return NextResponse.redirect(new URL("/", request.url));
    }
  }

  // ── Beta gate: market creation is admin-only on chain (v22dev item 14) ──────
  {
    if (isBetaGateBlockedPath(request.nextUrl.pathname, isBetaGateEnabled())) {
      return NextResponse.redirect(new URL("/markets", request.url));
    }
  }

  // ── /markets/:slab → /trade/:slab (GH#1558) ─────────────────────────────
  const marketsMatch = _marketsSlabRe.exec(request.nextUrl.pathname);
  if (marketsMatch) {
    const slab = marketsMatch[1];
    const destination = new URL(`/trade/${slab}`, request.url);
    // Preserve query string if present (e.g. ?ref=share)
    destination.search = request.nextUrl.search;
    return NextResponse.redirect(destination, { status: 308 });
  }

  // ── IP Blocklist check ─────────────────────────────────────────────────────
  // Resolve client IP using the same fail-closed proxy-depth logic as the rate limiter (#3857).
  if (_blocklist.length > 0) {
    // depth 0 / short chain / non-IP hop -> "unknown", which matches no blocklist entry
    // (depth 0 warned once at module load, above).
    const _clientIp = resolveClientIp(request.headers.get("x-forwarded-for"), trustedProxyDepth());
    if (isIpBlocked(_clientIp, _blocklist)) {
      return new NextResponse(JSON.stringify({ error: "Forbidden" }), {
        status: 403,
        headers: { "Content-Type": "application/json" },
      });
    }
  }

  // ── Under /api only the addresses listed in lib/served-routes.ts are answered; before the lock and the limiter, which have nothing to guard on the others ──
  if (isLeanEngine() && notServed(request.nextUrl.pathname, request.method)) {
    const res = new NextResponse(JSON.stringify({ error: "not a route of this app" }), { status: 410, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
    addSecurityHeaders(res);
    return res;
  }

  // ── Open devnet: the pages of the waitlist lead to the home page (with the lock on, they stay) ──
  if (isLeanEngine() && !gateEnabled() && (request.nextUrl.pathname === LOCKED_PATH || request.nextUrl.pathname === "/enter")) {
    const res = NextResponse.redirect(new URL("/", request.url), { status: 303 });
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer"); // an old link carries its token in the address
    addSecurityHeaders(res);
    return res;
  }

  // ── Devnet v2 waitlist lock (PLAYGROUND_GATE_ENABLED) ─────────────────────
  // Off unless PLAYGROUND_GATE_ENABLED === "true" (kill switch: unset → this
  // block is a no-op and everything below behaves exactly as before). On: no
  // valid pg_access session cookie (minted by /enter from a percolator.trade
  // handoff, the team bypass or the judge door) → pages 307 to /locked, /api/* 401 JSON.
  // Exemptions and why each is safe: lib/playground-gate.ts.
  {
    const decision = await gateDecision(
      request.nextUrl.pathname,
      request.method,
      request.cookies.get(SESSION_COOKIE)?.value,
    );
    if (decision === "unauthorized") {
      const res = new NextResponse(JSON.stringify({ error: "Playground access required" }), {
        status: 401,
        headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
      });
      addSecurityHeaders(res);
      return res;
    }
    if (decision === "redirect-locked") {
      const url = request.nextUrl.clone();
      url.pathname = LOCKED_PATH;
      url.search = "";
      const res = NextResponse.redirect(url, { status: 307 });
      res.headers.set("Cache-Control", "no-store");
      addSecurityHeaders(res);
      return res;
    }
  }

  // ── Slab blocklist guards (GH#1363, GH#1390) ─────────────────────────────
  // next.config.ts rewrites /api/funding/:slab, /api/open-interest/:slab, and
  // /api/insurance/:slab → Railway before route handlers run, making the
  // route.ts blocklist check unreachable for those paths.
  // Check here (pre-rewrite) and return 404 for any blocked slab.
  if (_blockedSlabFromPath(request.nextUrl.pathname)) {
    return new NextResponse(JSON.stringify({ error: "Market not found" }), {
      status: 404,
      headers: { "Content-Type": "application/json" },
    });
  }

  // ── Admin route guard ──────────────────────────────────────────────────────
  // Was a Supabase Auth + admin_users check, but we pivoted admin auth to
  // Privy + PRIVY_ADMIN_EMAILS (see lib/admin-session.ts) when the trading
  // Supabase project went away. Privy session lives in the browser and gets
  // attached to admin API calls via useAdminFetch, so the middleware can't
  // verify the Privy session in the Edge runtime without bundling the SDK.
  //
  // Instead:
  //   • The /admin page itself calls /api/admin/whoami on mount and bounces
  //     to /admin/login if the Privy session isn't an allowlisted admin.
  //   • Every /api/admin/* route gates on requireAdminSession(req) server-
  //     side, so even if the page leaked HTML the data is locked down.
  //
  // #2342 / STATE AS OF 2026-09-02: NEITHER OF THOSE ROUTES EXISTS IN THIS REPO
  // ANY MORE. There is no `app/admin` page and no `app/api/admin/*` handler —
  // the built route manifest has no /admin entry, and `requireAdminSession`
  // (lib/admin-session.ts) has zero callers outside its own test. The admin
  // surface now lives in the separate API service.
  //
  // The branch below is dead for the routes it names, and is kept only so that
  // an /admin path re-added here inherits the security headers rather than
  // silently skipping them.
  //
  // Recorded because the two bullets above, read alone, assert that admin data
  // "is locked down" by handlers in this repo — and a reader checking that claim
  // would find nothing to check. #2342 asked for a middleware guard as
  // defence-in-depth against a future route forgetting its own check. The
  // accurate answer today is that there is no route here to forget, and the
  // middleware cannot verify a Privy session in the Edge runtime anyway (see
  // above). If admin routes return, add the guard WITH them — do not trust this
  // comment to still be true.
  //
  // We still attach the security headers + skip /admin/login from any host-
  // level redirects above.
  const isAdminRoute =
    request.nextUrl.pathname.startsWith("/admin") &&
    !request.nextUrl.pathname.startsWith("/admin/login");

  if (isAdminRoute) {
    const response = NextResponse.next();
    addSecurityHeaders(response);
    return response;
  }

  // Extract client IP respecting TRUSTED_PROXY_DEPTH env var (#3857).
  // - TRUSTED_PROXY_DEPTH=0: Ignore X-Forwarded-For (direct exposure, no proxy)
  // - TRUSTED_PROXY_DEPTH=1: One proxy layer (Vercel, Cloudflare) — use last IP
  // - TRUSTED_PROXY_DEPTH=2: Two proxy layers — use second-to-last IP
  // Short chains or non-IP hops fail closed to "unknown"; IPv6 addresses collapse to /64.
  const ip = normalizeAddress(resolveClientIp(request.headers.get("x-forwarded-for"), trustedProxyDepth()));
  if (request.nextUrl.pathname === REPORT_PATH) return reportGate(ip);
  const isApi = request.nextUrl.pathname.startsWith("/api/");

  if (isApi) {
    const isRpc = request.nextUrl.pathname === "/api/rpc";
    const own = ownCount(request.method, request.nextUrl);
    const { allowed, remaining, reset } = own ? _getInMemoryRateLimit(ip, false, own) : await getRateLimit(ip, isRpc);
    const limit = own ? OWN_COUNTS[own].max : isRpc ? RPC_RATE_LIMIT_MAX : RATE_LIMIT_MAX;

    // FIX(GH#1245): gate on `allowed` (the authoritative boolean) rather than
    // `remaining <= 0`.  The old guard blocked the last *allowed* request
    // whenever remaining hit 0 — an off-by-one that manifested as "rate limit
    // fires one request too early" in single-instance envs and "never fires"
    // in distributed Edge (each isolate has its own in-memory counter at 0).
    if (!allowed) {
      // GH#1819: Log rate limit events for monitoring and alerting
      // no address of the caller: nothing we keep may say whose connection it was
      const logContext = {
        path: request.nextUrl.pathname,
        rpcLimit: isRpc,
        limit,
        remaining,
        reset,
      };
      console.warn("[RateLimit] Request blocked:", JSON.stringify(logContext));
      const sending = noteServer({ route: request.nextUrl.pathname, status: 429, msg: "refused: too many requests from one address", limit: `${isRpc ? "rpc" : "api"}-${limit}-a-minute`, visit: visitOf(request.headers) });
      if (sending) event?.waitUntil(sending);

      return new NextResponse(
        JSON.stringify({ error: "Too many requests. Please try again later." }),
        {
          status: 429,
          headers: {
            "Content-Type": "application/json",
            "X-RateLimit-Limit": String(limit),
            "X-RateLimit-Remaining": "0",
            "X-RateLimit-Reset": String(reset),
            "Retry-After": String(reset),
          },
        }
      );
    }

    const response = NextResponse.next();
    response.headers.set("X-RateLimit-Limit", String(limit));
    response.headers.set("X-RateLimit-Remaining", String(remaining));
    response.headers.set("X-RateLimit-Reset", String(reset));
    addSecurityHeaders(response);
    return response;
  }

  // Static-rendering perf: the CSP no longer uses a per-request nonce, so the
  // layout can be statically prerendered + CDN-cached instead of force-dynamic
  // server-rendered (which cost ~1s TTFB on a cold serverless start). script-src
  // falls back to the 'unsafe-inline' already declared in addSecurityHeaders.
  // React escapes rendered output by default so baseline XSS protection remains;
  // this drops the nonce defense-in-depth layer, a deliberate trade for the
  // devnet playground's load speed. No per-request nonce → HTML is cacheable.
  // /move with its flag off: the page's own notFound() is streamed under app/loading.tsx, so it answered 200.
  // A path no route has gets the not-found page with a real 404.
  const response = request.nextUrl.pathname === "/move" && !isMoveFlowEnabled()
    ? NextResponse.rewrite(new URL("/move-not-here", request.url), { status: 404 })
    : NextResponse.next();
  // The TradingView library's files carry their own, stricter CSP from next.config.ts (TV_FRAME_CSP:
  // connect-src 'self', frame-ancestors 'self', data: fonts). A header set here would replace it, so
  // leave CSP to next.config for that folder and add the rest.
  addSecurityHeaders(response, undefined, { skipCsp: isChartingLibraryPath(request.nextUrl.pathname) });
  return response;
}

function isChartingLibraryPath(pathname: string): boolean {
  return pathname.startsWith("/charting_library/");
}

function addSecurityHeaders(response: NextResponse, nonce?: string, opts: { skipCsp?: boolean } = {}) {
  // CSP with nonce-based inline script protection
  // - 'unsafe-eval' REMOVED (issue #633): audited all 241 production chunks — zero eval(),
  //   new Function(), or string-arg setTimeout calls found. Wallet adapters (Phantom, Solflare)
  //   run in extension contexts not subject to page CSP.
  // - 'unsafe-inline': Fallback for browsers that don't support nonces.
  //   When nonce is present, CSP2+ browsers ignore 'unsafe-inline' for scripts.
  // - style-src 'unsafe-inline': Required by Next.js for inline style injection.
  const scriptNonce = nonce ? `'nonce-${nonce}' ` : "";
  // Next.js dev mode (Turbopack/RSC client) requires eval() to hydrate the app.
  // Production chunks have zero eval() (issue #633), so gate 'unsafe-eval' to
  // development only — prod CSP stays strict, dev renders instead of blanking.
  const isDev = process.env.NODE_ENV !== "production";
  const devEval = isDev ? "'unsafe-eval' " : "";
  // Phase 1 trade-terminal rebuild: the local pool-price WS dev server
  // (scripts/local-price-ws-server.ts, see BUILD-LOG.md) runs on
  // ws://localhost:8787 and is NOT covered by any existing connect-src
  // entry — every entry above is a specific https/wss remote host. Without
  // this, the browser silently blocks the connection (no console error
  // beyond a CSP violation notice; useLivePrice() falls back to REST/
  // on-chain seed only, with no other visible symptom). Dev-only, gated the
  // same way as devEval above — never present in a production CSP.
  const devLocalWs = isDev ? "ws://localhost:* http://localhost:* " : "";
  // The configured price-WS origin itself (exact host only; lib/price-ws-csp.ts), resolved per request the same way
  // /api/runtime-config resolves it for the browser (PRICE_WS_URL, else NEXT_PUBLIC_WS_URL; lib/price-ws-url.ts).
  // Built from the same predicate's output (lib/price-ws-csp.ts): served ⇔ allowed. Production: wss:// only.
  const priceWs = priceWsConnectSrc(resolveServerPriceWsUrl(process.env), { allowLocalWs: process.env.NODE_ENV !== "production" })
    // the live price stream (lib/live): exactly its configured origin, by the same predicate (lib/price-ws-url.ts resolveServerLiveWsUrl)
    + priceWsConnectSrc(resolveServerLiveWsUrl(process.env), { allowLocalWs: process.env.NODE_ENV !== "production" });
  // the Lean history indexer (HistoryPanel): exactly its configured origin (lib/lean-indexer-csp.ts)
  const leanIdx = leanIndexerConnectSrc(process.env.NEXT_PUBLIC_LEAN_INDEXER_URL);
  // the three price servers of the launch pools: exactly the configured addresses (lib/order-servers-csp.ts)
  const orderServers = orderServersConnectSrc(process.env.NEXT_PUBLIC_LEAN_ORDER_SERVERS);
  // Sentry browser ingest (exact DSN host; "" when no DSN is configured, so the CSP is unchanged then)
  const sentryIngest = sentryConnectSrc(process.env.NEXT_PUBLIC_SENTRY_DSN);
  // the second address for error reports, when our own route cannot be reached (lib/obs/report)
  const reportBeacon = beaconConnectSrc(process.env.NEXT_PUBLIC_OBS_BEACON_URL);
  const csp = [
    "default-src 'self'",
    // challenges.cloudflare.com: Turnstile widget script (api.js). Loaded
    // by `components/waitlist/TurnstileGate.tsx` on the /waitlist surface
    // to render the bot-defence challenge; without this entry the script
    // is blocked and every submit button stays disabled.
    // Analytics: googletagmanager.com loads gtag.js (GA4);
    // static.cloudflareinsights.com loads the Cloudflare Web Analytics beacon.
    // Vercel Web Analytics loads from same-origin /_vercel/* (covered by 'self').
    `script-src 'self' ${scriptNonce}${devEval}'unsafe-inline' https://cdn.vercel-insights.com https://challenges.cloudflare.com https://www.googletagmanager.com https://static.cloudflareinsights.com`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https: blob:",
    // GH#1283: Added https://lite.jup.ag — used by useCreateMarket to fetch token price
    // via /v6/price endpoint for HYPERP/Pump.fun oracle markets during deposit flow.
    // The live price-WS service (NEXT_PUBLIC_WS_URL) is a Railway host, covered by
    // wss://*.up.railway.app. The api.percolatorlaunch.com entries (GH#1982) are gone with the
    // retired percolator-api.
    // challenges.cloudflare.com is appended for the Turnstile widget's
    // XHR back-channel (telemetry + challenge-state checks). Same
    // origin as the script load.
    `connect-src 'self' https://privy.percolator.trade wss://privy.percolator.trade ${devLocalWs}${priceWs}${leanIdx}${orderServers}${sentryIngest}${reportBeacon}https://*.solana.com wss://*.solana.com https://*.supabase.co wss://*.supabase.co https://*.vercel-insights.com https://api.coingecko.com https://api.geckoterminal.com https://*.helius-rpc.com wss://*.helius-rpc.com https://api.dexscreener.com https://*.up.railway.app wss://*.up.railway.app https://lite.jup.ag https://token.jup.ag https://tokens.jup.ag https://auth.privy.io https://embedded-wallets.privy.io https://*.privy.systems https://*.rpc.privy.systems https://explorer-api.walletconnect.com wss://relay.walletconnect.com wss://relay.walletconnect.org wss://www.walletlink.org https://challenges.cloudflare.com https://www.googletagmanager.com https://*.google-analytics.com https://*.analytics.google.com https://cloudflareinsights.com blob:`,
    // Removed https://*.vercel.app wildcard (issue #635) — no legitimate use case for embedding
    // arbitrary Vercel-hosted content in iframes. frame-src controls outbound iframe embedding.
    // challenges.cloudflare.com is the iframe origin the Turnstile widget
    // renders into — distinct from the api.js script-src entry above.
    // SOL-3 / S-2 (v2.2 QA 2026-10-11): Solflare's connect/sign iframe is served from
    // connect.solflare.com (not solflare.com); without it Chrome blocks the frame and shows a
    // full-page "This content is blocked" overlay that eats clicks after every wallet action.
    "frame-src 'self' https://privy.percolator.trade https://auth.privy.io https://embedded-wallets.privy.io https://*.privy.systems https://phantom.app https://solflare.com https://connect.solflare.com https://verify.walletconnect.com https://verify.walletconnect.org https://challenges.cloudflare.com",
    // Removed https://*.vercel.app wildcard (issue #632) — any Vercel project could embed the app,
    // creating a clickjacking surface over wallet/sign flows. Keep only the specific preview URL.
    "frame-ancestors 'self' https://percolatorlaunch.com https://*.percolatorlaunch.com https://percolator-launch.vercel.app",
    "object-src 'none'",
    "base-uri 'self'",
  ].join("; ");

  if (!opts.skipCsp) response.headers.set("Content-Security-Policy", csp);
  // HSTS: enforce HTTPS for 2 years, include subdomains, allow preload list submission.
  // Vercel may add this at the edge, but explicit is defense-in-depth.
  response.headers.set("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
  response.headers.set("X-Content-Type-Options", "nosniff");
  // SAMEORIGIN allows Privy's embedded wallet iframes to work.
  // frame-ancestors CSP directive provides more granular control.
  response.headers.set("X-Frame-Options", "SAMEORIGIN");
  response.headers.set("X-XSS-Protection", "0");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}

export const config = {
  matcher: [
    // Only build output that is public by construction skips the proxy: /_next/static/ and the
    // exact /_next/image. There are no extension or public-folder skips: every other path (public/
    // assets, /favicon.ico, /x.txt, /.well-known/*, /_vercel/*) reaches the gate, which exempts an
    // explicit list of exact paths (lib/playground-gate.ts).
    // Council r4 R3-12: the /_next/static/ skip applies only when the rest of the path has no
    // dot-segment / encoded dot-slash / backslash, so `/_next/static/../trade` is NOT skipped.
    // Council r5 #6: `_next/image$` is anchored and the directory skip needs its trailing slash, so
    // `/_next/image/x` and `/_next/staticx` reach the gate.
    "/((?!_next/static/(?!.*(?:\\.\\.|%2[eEfF]|%5[cC]|\\\\))|_next/image$).*)",
  ],
};
