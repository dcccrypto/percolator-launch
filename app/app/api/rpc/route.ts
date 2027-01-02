import { NextRequest, NextResponse } from "next/server";
import bs58 from "bs58";
import { getRpcEndpoint, getAllProgramIds, getConfig } from "@/lib/config";
import { leanGpaPrograms, leanReadPolicy, isEmptyGpa } from "@/lib/engine/lean-gpa-programs";
import { createHash, timingSafeEqual } from "crypto";
import { getClientIp } from "@/lib/get-client-ip";
import { createUpstashRateLimiter } from "@/lib/upstash-rate-limit";
import { rpcCallCost } from "@/lib/rpc-call-cost";
import { RPC_MAX_BATCH_SIZE } from "@/lib/rpc-limits";
import { checkAdminSecret } from "@/lib/admin-secret";
import { createAccountInfoCoalescer, parseAccountInfoParams, thrownBy, type Sender, type JsonRpcResponse } from "@/lib/rpc-coalesce";
import { appUpstreams, redactJson, safeErrorText, sharedUpstreamPool, UpstreamRateLimitedError, type UpstreamSpec } from "@/lib/rpc-upstreams";
import { RATE_LIMITED_RPC_ERROR } from "@/lib/server-rpc";
import { appRpcOverride } from "@/lib/app-rpc-url";
import { noteServer, visitOf } from "@/lib/obs/report/server";

/**
 * AUD-RAPP #3563: results that mean "every upstream refused for rate". A single request answers HTTP 429 with one; a batch answers 429
 * only when every item is one. Kept out of the JSON (a WeakSet), so the body is a plain JSON-RPC error either way.
 */
const rateLimitedResults = new WeakSet<object>();
function upstreamFailureResult(err: unknown, id: unknown): Record<string, unknown> {
  if (err instanceof UpstreamRateLimitedError) {
    const r = { jsonrpc: "2.0", error: { ...RATE_LIMITED_RPC_ERROR }, id };
    rateLimitedResults.add(r);
    return r;
  }
  return { jsonrpc: "2.0", error: { code: -32603, message: "Upstream RPC request failed" }, id };
}
const isRateLimitedResult = (r: unknown): boolean => typeof r === "object" && r !== null && rateLimitedResults.has(r);
import { recordAccountRead, recordRpcRequest, recordUpstreamCall, getRpcMetricsSnapshot } from "@/lib/rpc-metrics";

export const dynamic = "force-dynamic";

/**
 * RPC proxy endpoint — forwards JSON-RPC requests to Helius while keeping the API key server-side.
 * This prevents exposing HELIUS_API_KEY in the client bundle.
 *
 * Supports both single requests and JSON-RPC batch requests (arrays).
 * Includes response caching for read-only methods to reduce upstream load.
 *
 * Single request:
 *   POST { jsonrpc: "2.0", id: 1, method: "getHealth", params: [] }
 *
 * Batch request:
 *   POST [
 *     { jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [...] },
 *     { jsonrpc: "2.0", id: 2, method: "getBalance", params: [...] },
 *   ]
 */

/**
 * PERC-8310: Network guard — restrict ?network= override by deployment environment.
 *
 * Problem (GH#1945): any caller could pass ?network=mainnet to route traffic to the mainnet
 * Helius key even on a devnet deployment, draining quota and bypassing traffic policy.
 *
 * Rules:
 *   1. If NEXT_PUBLIC_DEFAULT_NETWORK=devnet, mainnet routing is hard-disabled.
 *      Callers attempting ?network=mainnet receive HTTP 403 Forbidden.
 *   2. If mainnet routing is allowed (mainnet deployment), callers must include
 *      the internal API secret (INTERNAL_API_SECRET env var) in the
 *      X-Internal-Token header. Requests without a valid secret receive 403.
 *      Server-side callers (no Origin header) are still guarded by the secret.
 *   3. devnet routing (?network=devnet) is always allowed without extra auth on
 *      devnet deployments; on mainnet deployments it requires the same secret.
 *
 * This prevents unauthenticated external actors from steering network traffic.
 */

/** Returns the deployment network from env, defaulting to "mainnet" */
function getDeploymentNetwork(): "mainnet" | "devnet" {
  const n = process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim();
  return n === "devnet" ? "devnet" : "mainnet";
}

/**
 * Timing-safe comparison of an inbound token against INTERNAL_API_SECRET.
 *
 * Returns true iff INTERNAL_API_SECRET is set, non-empty, and the provided
 * token matches it exactly. Fails closed when the env var is unset/empty so
 * misconfig cannot widen access. Both values are SHA-256 hashed before the
 * compare so buffers have equal length and the comparison time is independent
 * of the secret length.
 *
 * Shared by the no-Origin server-call gate in isAllowedOrigin and the
 * cross-network override gate in validateNetworkOverride. One canonical
 * comparison, one place to audit.
 */
function checkInternalSecret(token: string | null | undefined): boolean {
  const secret = process.env.INTERNAL_API_SECRET?.trim();
  if (!secret) return false;
  const expected = createHash("sha256").update(secret).digest();
  const provided = createHash("sha256").update(token ?? "").digest();
  return timingSafeEqual(expected, provided);
}

/**
 * Validate that a network override is permitted for this deployment.
 * Returns an error response string, or null if allowed.
 */
function validateNetworkOverride(
  requestedNetwork: "mainnet" | "devnet",
  authHeader: string | null,
): { error: string; status: number } | null {
  const deploymentNetwork = getDeploymentNetwork();

  // Rule 1: devnet-only deployment — hard-block mainnet routing
  if (deploymentNetwork === "devnet" && requestedNetwork === "mainnet") {
    console.warn("[/api/rpc] PERC-8310: mainnet routing blocked on devnet deployment");
    return { error: "Mainnet routing is not available on this deployment", status: 403 };
  }

  // Rule 2 & 3: any cross-network override requires internal auth secret
  if (requestedNetwork !== deploymentNetwork) {
    if (!checkInternalSecret(authHeader)) {
      console.warn("[/api/rpc] PERC-8310: network override blocked (missing/invalid INTERNAL_API_SECRET)");
      return { error: "Network override requires authentication", status: 403 };
    }
  }

  return null;
}

/**
 * The MAINNET primary when APP_MAINNET_RPC_URLS is not set (unchanged, PERC-469 / v22dev item 17):
 *   APP_MAINNET_RPC_URL → MAINNET_RPC_URL → (explicit ?network=mainnet) HELIUS_MAINNET_API_KEY / HELIUS_API_KEY → public mainnet,
 *   (default path) getRpcEndpoint().
 * DEVNET never comes here: v22dev 10a, lib/rpc-upstreams.ts appDevnetRpcUrls (APP_DEVNET_RPC_URLS, else the keyless list
 * api.devnet.solana.com → OnFinality public). The keeper's Helius key is never an app devnet upstream.
 * No Origin or other impersonating header is sent upstream.
 */
function mainnetPrimary(explicitOverride: boolean): string {
  const override = appRpcOverride("mainnet");
  if (override) return override;
  if (!explicitOverride) return getRpcEndpoint();
  const key = (process.env.HELIUS_MAINNET_API_KEY ?? process.env.HELIUS_API_KEY ?? "").trim();
  return key ? `https://mainnet.helius-rpc.com/?api-key=${key}` : "https://api.mainnet-beta.solana.com";
}

/** Lazy per-network upstream list cache (server env does not change at runtime). Key: "mainnet" | "devnet" | "default". */
const _upstreamCache: Partial<Record<string, UpstreamSpec[]>> = {};

/** The ordered upstreams for a request's network. Same list, same allowlist, for every call. */
function upstreamsFor(networkOverride?: "mainnet" | "devnet"): UpstreamSpec[] {
  const cacheKey = networkOverride ?? "default";
  const cached = _upstreamCache[cacheKey];
  if (cached) return cached;
  const network = networkOverride ?? getDeploymentNetwork();
  const list = appUpstreams(network, () => mainnetPrimary(!!networkOverride));
  _upstreamCache[cacheKey] = list;
  return list;
}

/**
 * One JSON-RPC call through the ordered upstreams (lib/rpc-upstreams.ts): the first healthy one answers; quota / 429 / 5xx / network
 * failures move on to the next and cool the failed one down. Anything returned is scrubbed of upstream URLs, hosts and keys; a total
 * failure throws one generic error (no upstream detail).
 */
async function callUpstream(body: unknown, networkOverride?: "mainnet" | "devnet"): Promise<JsonRpcResponse> {
  const ups = upstreamsFor(networkOverride);
  const t0 = Date.now(), m = (body as { method?: unknown } | null)?.method, rpc = typeof m === "string" ? m : undefined;
  try {
    const data = await sharedUpstreamPool().post(ups, body, networkOverride ?? getDeploymentNetwork());
    const ms = Date.now() - t0;
    if (ms > SLOW_UPSTREAM_MS) noteServer({ route: "/api/rpc", level: "warn", msg: "slow upstream RPC call", rpc, ms });
    return redactJson(data, ups) as JsonRpcResponse;
  } catch (err) {
    const limited = err instanceof UpstreamRateLimitedError;
    noteServer({ route: "/api/rpc", status: limited ? 429 : 502, level: "error", msg: limited ? "every upstream RPC refused for rate" : `upstream RPC failed: ${safeErrorText(err, ups)}`, rpc, ms: Date.now() - t0, ...(limited ? { limit: "upstream-rpc" } : {}) });
    throw err;
  }
}

/** an upstream call slower than this is recorded */
const SLOW_UPSTREAM_MS = 5_000;

/**
 * Allowlist of JSON-RPC methods that may be proxied to Helius.
 * Prevents abuse of the API key for unauthorized operations.
 *
 * PERC-8308: sendTransaction and simulateTransaction were originally excluded.
 * Re-enabled (a70eebd1) — origin guard prevents external abuse of the Helius
 * key while allowing user-signed transactions from the app.
 */
const ALLOWED_RPC_METHODS = new Set([
  // Health & cluster
  "getHealth",
  "getVersion",
  // v2.2 QA NB-2: the client proves the cluster once per session before it builds a transaction (lib/v22/devnet-guard.ts).
  "getGenesisHash",
  "getSlot",
  // how long a slot takes on this network: the programs count every delay in slots
  "getRecentPerformanceSamples",
  "getBlockHeight",
  "getEpochInfo",
  // Account queries
  "getAccountInfo",
  "getMultipleAccounts",
  "getBalance",
  "getTokenAccountBalance",
  "getTokenAccountsByOwner",
  "getProgramAccounts",
  // Transaction queries
  "getTransaction",
  "getSignaturesForAddress",
  "getSignatureStatuses",
  "getLatestBlockhash",
  "getRecentPrioritizationFees",
  "getFeeForMessage",
  "isBlockhashValid",
  // Misc read
  "getMinimumBalanceForRentExemption",
  "getSupply",
  // Helius DAS API — token metadata resolution (PERC-198)
  "getAsset",
  "getAssetBatch",
  // Transaction submission — required for wallet to send signed transactions.
  // Safe: transactions are user-signed, API key abuse is mitigated by origin check.
  "sendTransaction",
  "simulateTransaction",
]);

/** Maximum number of requests allowed in a single batch */
const MAX_BATCH_SIZE = RPC_MAX_BATCH_SIZE;

/**
 * Methods whose responses can be cached briefly (read-only, non-user-specific).
 * Cache TTL varies by method — slot/blockhash change every ~400ms, account data less often.
 */
const CACHEABLE_METHODS: Record<string, number> = {
  getHealth: 5_000,
  getVersion: 60_000,
  getGenesisHash: 3_600_000,
  getSlot: 2_000,
  getRecentPerformanceSamples: 600_000,
  getBlockHeight: 2_000,
  getEpochInfo: 10_000,
  // Account-data reads drive live balances/positions in a trading UI. Kept low
  // so a post-trade refresh reflects the settled state within ~1-2s instead of
  // showing a stale cached balance (a hard 3-5s cache made "my balance didn't
  // update after I traded" — the portfolio is read via getProgramAccounts on
  // v17). Still deduped enough to absorb burst polling.
  getAccountInfo: 1_000,
  getMultipleAccounts: 1_000,
  getBalance: 1_000,
  getTokenAccountBalance: 1_000,
  getProgramAccounts: 1_500,
  getMinimumBalanceForRentExemption: 60_000,
  getSupply: 10_000,
  getRecentPrioritizationFees: 5_000,
};

/** Lean only (see leanReadPolicy): the last good answer of an eligible read, served when the upstream fails */
const staleStore = new Map<string, { data: unknown; at: number }>();
function staleAnswer(req: JsonRpcRequest, key: string): unknown | null {
  const pol = leanReadPolicy(req); if (!pol) return null;
  const e = staleStore.get(key);
  if (!e || Date.now() - e.at > pol.staleMs) return null;
  console.warn(`[/api/rpc] upstream failed for ${req.method}: serving the last good answer (${Math.round((Date.now() - e.at) / 1000)} s old)`);
  return { ...(e.data as Record<string, unknown>), id: req.id };
}

/**
 * In-memory cache with TTL, the least recently used entry goes first. What everybody shares and keeps for long (genesis hash, rent, the slow scans and static accounts)
 * is kept apart from the reads of one second, of which every visitor has some of its own: they would push it out in seconds.
 */
type Cache = Map<string, { data: unknown; expiresAt: number }>;
const cache: Cache = new Map(), lasting: Cache = new Map();
const MAX_CACHE_SIZE = 2_000, MAX_LASTING_SIZE = 500, LASTING_FROM_MS = 2_500;

function getCacheKey(method: string, params: unknown): string {
  // Hash the cache key to prevent leaking sensitive request patterns or wallet identifiers
  // that might be present in params (e.g., getTokenAccountsByOwner with specific wallet)
  const plainKey = `${method}:${JSON.stringify(params ?? [])}`;
  return createHash("sha256").update(plainKey).digest("hex");
}

function getCached(key: string): unknown | undefined {
  const at = lasting.has(key) ? lasting : cache, entry = at.get(key);
  if (!entry) return undefined;
  at.delete(key);
  if (Date.now() > entry.expiresAt) return undefined;
  at.set(key, entry);
  return entry.data;
}

function setCache(key: string, data: unknown, ttlMs: number): void {
  const [at, other, max] = ttlMs >= LASTING_FROM_MS ? [lasting, cache, MAX_LASTING_SIZE] : [cache, lasting, MAX_CACHE_SIZE];
  other.delete(key); // an empty scan is kept short, the same scan with something in it long
  at.delete(key);
  if (at.size >= max) at.delete(at.keys().next().value!);
  at.set(key, { data, expiresAt: Date.now() + ttlMs });
}

/** Methods that mutate state — never cache, never deduplicate */
const MUTATING_METHODS = new Set<string>(["sendTransaction", "simulateTransaction"]);

/**
 * In-flight request deduplication — if the same read request is already being
 * fetched upstream, return the same promise instead of sending a duplicate.
 */
const inflightRequests = new Map<string, Promise<unknown>>();

interface JsonRpcRequest {
  jsonrpc: string;
  id: unknown;
  method: string;
  params?: unknown;
}

const MAX_GPA_MEMCMP_BYTES = 128;
/**
 * Longest text that can encode MAX_GPA_MEMCMP_BYTES: 175 base58 chars (ceil(128 * log 256 / log 58));
 * base64 needs 172. Checked BEFORE decoding: bs58.decode is ~quadratic (a 200k-char string costs
 * ~20 s of CPU), so an unbounded string would be a per-request CPU sink on this route.
 */
const MAX_GPA_MEMCMP_CHARS = 175;

/** Validate decoded memcmp bytes before forwarding to the RPC. */
function isValidGpaMemcmpBytes(
  bytes: unknown,
  encoding: unknown,
): boolean {
  if (typeof bytes !== "string" || bytes.length === 0 || bytes.length > MAX_GPA_MEMCMP_CHARS) {
    return false;
  }

  try {
    if (encoding === undefined || encoding === "base58") {
      const decoded = bs58.decode(bytes);
      return decoded.length > 0 &&
        decoded.length <= MAX_GPA_MEMCMP_BYTES;
    }

    if (encoding !== "base64") return false;

    // Buffer.from(..., "base64") is permissive.
    // Require canonical, padded standard Base64.
    const canonicalBase64 =
      /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

    if (!canonicalBase64.test(bytes)) return false;

    const decoded = Buffer.from(bytes, "base64");

    return decoded.length > 0 &&
      decoded.length <= MAX_GPA_MEMCMP_BYTES &&
      decoded.toString("base64") === bytes;
  } catch {
    return false;
  }
}

/** Validate a single JSON-RPC request, return error response or null if valid */
function validateRequest(req: Record<string, unknown>): { jsonrpc: string; error: { code: number; message: string }; id: unknown } | null {
  const method = req?.method;
  if (!method || typeof method !== "string") {
    return {
      jsonrpc: "2.0",
      error: { code: -32600, message: "Invalid request: missing method" },
      id: req?.id ?? null,
    };
  }
  if (!ALLOWED_RPC_METHODS.has(method)) {
    console.warn(`[/api/rpc] Blocked disallowed method: ${method}`);
    return {
      jsonrpc: "2.0",
      error: { code: -32601, message: `Method not allowed: ${method}` },
      id: req?.id ?? null,
    };
  }
  // #2204: getProgramAccounts must be bounded. An unfiltered getProgramAccounts over a busy
  // program returns every account and is fully materialized in this Node process — a single
  // request can exhaust memory regardless of the per-IP rate limit. Require a non-empty
  // `filters` array containing at least one `dataSize` or `memcmp` so the upstream node bounds
  // the result set. (The app always queries with a dataSize + market memcmp; only an abusive
  // caller omits them.)
  if (method === "getProgramAccounts") {
    const params = req?.params;
    const cfg = Array.isArray(params) ? (params[1] as Record<string, unknown> | undefined) : undefined;

    // #2204 (second half): the filter requirement below bounds the RESULT SHAPE
    // but not the PROGRAM. The issue's own example — a full dump of the SPL Token
    // Program — passes a `dataSize: 165` filter happily and still returns every
    // token account on the cluster. A filter is not a bound when the program has
    // millions of matching accounts.
    //
    // So pin the program too. This proxy exists to serve THIS app, and the app
    // only ever queries programs it owns: the wrapper (plus every slab tier), the
    // matcher, the NFT program and the stake/vault program.
    const target = Array.isArray(params) ? params[0] : undefined;
    const appConfig = getConfig() as Record<string, unknown>;
    const extraIds = ["nftProgramId", "vaultProgramId", "matcherProgramId"]
      .map((k) => appConfig[k])
      .filter((v): v is string => typeof v === "string" && v.length > 0);
    const gpaAllowed = new Set<string>([...getAllProgramIds(), ...extraIds, ...leanGpaPrograms()]);
    if (typeof target !== "string" || !gpaAllowed.has(target)) {
      console.warn("[/api/rpc] Blocked getProgramAccounts for a non-Percolator program");
      return {
        jsonrpc: "2.0",
        error: {
          code: -32602,
          message: "getProgramAccounts is restricted to Percolator programs",
        },
        id: req?.id ?? null,
      };
    }

    const filters = cfg?.filters;
    const bounded =
      Array.isArray(filters) &&
      filters.length > 0 &&
      filters.every((f) => {
        if (!f || typeof f !== "object" || Array.isArray(f)) {
          return false;
        }

        const filter = f as Record<string, unknown>;

        if (Object.keys(filter).length !== 1) {
          return false;
        }

        if ("dataSize" in filter) {
          return typeof filter.dataSize === "number" &&
            Number.isSafeInteger(filter.dataSize) &&
            filter.dataSize >= 0;
        }

        if (!("memcmp" in filter)) return false;

        const cmp = filter.memcmp;

        if (!cmp || typeof cmp !== "object" || Array.isArray(cmp)) {
          return false;
        }

        const m = cmp as Record<string, unknown>;

        return typeof m.offset === "number" &&
          Number.isSafeInteger(m.offset) &&
          m.offset >= 0 &&
          Object.keys(m).every(
            (key) => key === "offset" ||
              key === "bytes" ||
              key === "encoding",
          ) &&
          isValidGpaMemcmpBytes(m.bytes, m.encoding);
      });
    if (!bounded) {
      console.warn("[/api/rpc] Blocked unbounded getProgramAccounts (no dataSize/memcmp filter)");
      return {
        jsonrpc: "2.0",
        error: {
          code: -32602,
          message: "getProgramAccounts requires a bounding filter (dataSize or memcmp)",
        },
        id: req?.id ?? null,
      };
    }
  }
  return null;
}

/**
 * Process a single validated JSON-RPC request with caching and deduplication.
 * @param networkOverride — optional "mainnet"|"devnet" to route to a specific Helius endpoint
 *   (used by Privy so both chains can be initialised without exposing any API key)
 */
/**
 * #2522: upstream RPC timeout. 15s is above p99 for a healthy provider and well
 * under the platform function limit, so a hung upstream surfaces as a clean
 * error to the caller instead of consuming the whole invocation budget.
 */
const RPC_UPSTREAM_TIMEOUT_MS = 15_000;

/**
 * One coalescer per upstream (network). Concurrent getAccountInfo reads with the same config are
 * merged into a single getMultipleAccounts upstream call (1 credit for up to 100 accounts).
 * Kill switch: RPC_COALESCE_ACCOUNT_INFO=0 restores one upstream call per read.
 */
const coalescers = new Map<string, ReturnType<typeof createAccountInfoCoalescer>>();
function coalescerFor(networkOverride?: "mainnet" | "devnet") {
  const k = networkOverride ?? "default";
  let c = coalescers.get(k);
  if (!c) {
    const send: Sender = async (body) => {
      // Upstream calls actually billed; the browser-facing `in` count is recorded per request.
      recordUpstreamCall(body.method);
      return callUpstream(body, networkOverride);
    };
    c = createAccountInfoCoalescer(send);
    coalescers.set(k, c);
  }
  return c;
}

async function processSingleRequest(
  req: JsonRpcRequest,
  networkOverride?: "mainnet" | "devnet",
): Promise<unknown> {
  const method = req.method;
  const isMutating = MUTATING_METHODS.has(method);
  const ttl = CACHEABLE_METHODS[method];
  // Include network in cache key so mainnet/devnet responses don't collide
  const cacheKey = !isMutating
    ? getCacheKey(`${networkOverride ?? "default"}:${method}`, req.params)
    : "";

  // Check cache for read-only methods
  if (ttl && !isMutating) {
    const cached = getCached(cacheKey);
    if (cached !== undefined) {
      recordRpcRequest(method, "hit");
      recordAccountRead(method, req.params);
      // Return cached response with the correct request id
      return { ...(cached as Record<string, unknown>), id: req.id };
    }
  }

  // Deduplicate in-flight requests for read-only methods
  if (!isMutating && inflightRequests.has(cacheKey)) {
    recordRpcRequest(method, "coalesced");
    recordAccountRead(method, req.params);
    // #2522: this await is OUTSIDE the try/catch below, so a rejection here
    // bypasses BUG 14's batch protection and fails the whole batch. That was
    // rare while the upstream fetch had no timeout (it hung rather than
    // rejected); adding AbortSignal.timeout makes rejection the NORMAL outcome
    // of a slow upstream, so the dedup path needs the same handling.
    // whoever waits for another's call gets what that caller gets, the last good answer included
    try {
      const result = (await inflightRequests.get(cacheKey)!) as Record<string, unknown>;
      return (result.error ? staleAnswer(req, cacheKey) : null) ?? { ...result, id: req.id };
    } catch (err) {
      console.error(`[/api/rpc] deduped request failed for method ${method}:`, safeErrorText(err, upstreamsFor(networkOverride)));
      return staleAnswer(req, cacheKey) ?? upstreamFailureResult(err, req.id);
    }
  }

  const coalescible =
    method === "getAccountInfo" && process.env.RPC_COALESCE_ACCOUNT_INFO !== "0"
      ? parseAccountInfoParams(req.params)
      : null;
  recordRpcRequest(method, "miss");
  recordAccountRead(method, req.params);
  const fetchPromise = coalescible
    ? coalescerFor(networkOverride).read(coalescible.pubkey, coalescible.config, req.id).then((r) => { const e = thrownBy(r); if (e !== undefined) throw e; return r; })
    : (async () => {
    // #2522: bound the upstream call. Without a signal this fetch inherits the
    // platform default (effectively none), so one unresponsive RPC holds the
    // route open until the function times out. That is worse than it looks here:
    // read-only requests are DEDUPLICATED on `cacheKey`, so every later caller
    // for the same method awaits the SAME hung promise (`:335-337`) rather than
    // issuing its own — one slow upstream call stalls all of them together.
    recordUpstreamCall(method);
    return await callUpstream(req, networkOverride);
  })();

  // Register in-flight for dedup
  if (!isMutating) {
    inflightRequests.set(cacheKey, fetchPromise);
  }

  try {
    const data = await fetchPromise;

    // Cache successful responses
    if (ttl && !isMutating && !data.error) {
      const pol = leanReadPolicy(req);
      const long = !!pol && !isEmptyGpa(data);
      setCache(cacheKey, data, long ? pol!.ttlMs : ttl);
      if (long) { staleStore.delete(cacheKey); if (staleStore.size >= 200) staleStore.delete(staleStore.keys().next().value as string); staleStore.set(cacheKey, { data, at: Date.now() }); }
    } else if (data.error && !isMutating) {
      const stale = staleAnswer(req, cacheKey);
      if (stale) return stale;
    }

    return data;
  } catch (err) {
    // BUG 14: an upstream network error (fetch rejects) or a non-JSON response body
    // (e.g. a 429 whose body is HTML/plaintext, so response.json() throws) must not
    // propagate out of here — this promise is one entry in a batch, and previously
    // an uncaught rejection failed the ENTIRE batch via Promise.all (see POST below),
    // discarding every other (successful) result with one HTTP 500. Return a
    // JSON-RPC error object carrying this item's id instead, so the rest of the
    // batch — and single-request callers — still get a well-formed response.
    console.error(`[/api/rpc] processSingleRequest failed for method ${method}:`, safeErrorText(err, upstreamsFor(networkOverride)));
    const stale = !isMutating ? staleAnswer(req, cacheKey) : null;
    if (stale) return stale;
    return upstreamFailureResult(err, req.id);
  } finally {
    inflightRequests.delete(cacheKey);
  }
}

/**
 * Enforce same-origin or authenticated server-call on every POST.
 *
 * Two acceptance paths:
 *   (a) Browser path — request carries Origin or Referer whose hostname is the
 *       apex domain, an allowed subdomain, or localhost. No token required.
 *   (b) Server path — request has neither Origin nor Referer (curl, internal
 *       services, cron jobs) and MUST present X-Internal-Token matching
 *       INTERNAL_API_SECRET. Fails closed when INTERNAL_API_SECRET is unset
 *       or empty, so misconfig cannot widen access.
 *
 * Anything else (foreign Origin, malformed URL, mismatched token) is rejected
 * with 403. Previously this gate had an unconditional `if (!origin && !referer)
 * return true` branch justified as "server-side calls have no Origin header,"
 * but no in-repo server caller routes through /api/rpc — `getRpcEndpoint()`
 * returns the direct Helius URL server-side. The bypass allowed any anonymous
 * external caller (curl, scripts, botnets) to drain paid Helius mainnet quota
 * and relay arbitrary user-signed transactions via the allowlisted methods.
 */
function isAllowedOrigin(req: NextRequest): boolean {
  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");

  // Server-side path: no browser-provided origin. Require the shared secret.
  // Any future internal caller (Railway service, cron, healthcheck) must send
  // X-Internal-Token: $INTERNAL_API_SECRET. Fails closed if the env var is
  // unset, so an unconfigured deployment cannot accidentally be open.
  if (!origin && !referer) {
    const ok = checkInternalSecret(req.headers.get("x-internal-token"));
    if (!ok) {
      console.warn("[/api/rpc] no-Origin request rejected (missing/invalid X-Internal-Token)");
    }
    return ok;
  }

  const hostToCheck = origin ?? referer ?? "";
  let hostname: string | null = null;
  try {
    hostname = new URL(hostToCheck).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!hostname) return false;

  if (hostname === "localhost" || hostname === "127.0.0.1") {
    // #2210: only trust a localhost Origin in DEVELOPMENT. In production this was an
    // unconditional bypass — any non-browser caller could send `Origin: http://localhost`
    // and drain the paid Helius key. Origin is client-controlled/spoofable, so localhost
    // is accepted only on a non-production deployment (local dev / preview).
    return process.env.NODE_ENV !== "production";
  }

  // Dev only: allow LAN / private-network hosts so the local playground works
  // when opened via the machine's LAN IP (e.g. a phone on the same WiFi).
  // Production stays locked to the apex domain below.
  if (process.env.NODE_ENV !== "production") {
    if (
      /^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(hostname) ||
      hostname.endsWith(".local")
    ) {
      return true;
    }
  }

  // Same-origin: the browser-set Origin/Referer host matches the host actually
  // serving this deployment. The browser always sets Origin to the real calling
  // page, so Origin-host === serving-host is a genuine same-origin request — this
  // makes /api/rpc work on ANY deployment domain (e.g. the devnet playground at
  // play.percolator.trade / percolator-playground.vercel.app, or a Vercel preview URL) without hardcoding
  // each one. The no-Origin server path above still requires X-Internal-Token, so
  // this does not reopen the anonymous-relay drain (PERC-8308).
  const servingHost = req.headers.get("host")?.split(":")[0]?.toLowerCase();
  if (servingHost && hostname === servingHost) {
    return true;
  }

  // Accept the apex domain and its subdomains too.
  return hostname === "percolatorlaunch.com" || hostname.endsWith(".percolatorlaunch.com");
}

/**
 * #2210: best-effort per-IP rate limit. The Origin/Referer check is defense-in-depth
 * ONLY — Origin is a client-controlled header, so a non-browser caller can spoof an
 * allowed value (e.g. `Origin: https://percolatorlaunch.com`) and still pass. To bound
 * paid-Helius-quota drain we cap requests per source IP.
 *
 * Uses the shared Upstash Redis limiter (app/lib/upstash-rate-limit.ts) so the count is
 * consistent across Vercel's multiple serverless instances — an in-memory Map here would
 * give every instance its own independent budget, which doesn't actually bound drain rate
 * under real (multi-instance) production traffic. Falls back to an in-memory sliding
 * window (same helper) when Upstash env vars are unconfigured (dev/CI).
 * Tunable via RPC_RATE_LIMIT_PER_WINDOW (positive integer, or "off" to disable).
 */
const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_DEFAULT = 200; // per IP / 10s

/**
 * Fail closed (#3935): only the explicit value "off" disables the limiter. Unset uses the default silently; blank,
 * non-numeric, 0, negative, fractional or non-finite values are misconfigurations -> default + a warning (never silently unlimited).
 */
function parseRateLimitMax(raw: string | undefined): number {
  if (raw === undefined) return RATE_LIMIT_DEFAULT;
  const v = raw.trim();
  if (v.toLowerCase() === "off") return 0; // 0 = disabled (explicit opt-out)
  const n = Number(v);
  if (/^\d+$/.test(v) && Number.isSafeInteger(n) && n > 0) return n;
  console.warn(`[/api/rpc] Invalid RPC_RATE_LIMIT_PER_WINDOW (expected a positive integer or "off"); using default ${RATE_LIMIT_DEFAULT}`);
  return RATE_LIMIT_DEFAULT;
}

const RATE_LIMIT_MAX = parseRateLimitMax(process.env.RPC_RATE_LIMIT_PER_WINDOW);
const rpcRateLimiter = createUpstashRateLimiter({
  limit: RATE_LIMIT_MAX,
  windowMs: RATE_LIMIT_WINDOW_MS,
  prefix: "rl:rpc-proxy",
  // every visitor's page calls this: without Redis the limiter must hold a whole launch-day crowd, not 500 addresses
  maxKeys: 20_000,
});

async function isRateLimited(req: NextRequest, cost: number): Promise<boolean> {
  if (RATE_LIMIT_MAX <= 0) return false; // explicit "off" only
  const ip = getClientIp(req);
  const result = await rpcRateLimiter.check(ip, cost);
  return !result.allowed;
}

export async function POST(req: NextRequest) {
  // PERC-8308: block external origin abuse of Helius API key
  if (!isAllowedOrigin(req)) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32600, message: "Forbidden" }, id: null },
      { status: 403 }
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch (error) {
    console.error("[/api/rpc] Error:", safeErrorText(error));
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32700, message: "Parse error" }, id: null },
      { status: 400 }
    );
  }

  // S3-C4: refuse an oversized batch BEFORE charging the limiter, so the cap is a
  // hard bound on calls per HTTP request.
  if (Array.isArray(body) && body.length > MAX_BATCH_SIZE) {
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32600, message: `Batch too large (max ${MAX_BATCH_SIZE})` }, id: null },
      { status: 400 }
    );
  }

  // #2210: per-IP rate limit — Origin is spoofable, so cap drain rate regardless.
  // S3-C4: a batch is charged one unit per entry.
  if (await isRateLimited(req, rpcCallCost(body))) {
    noteServer({ route: "/api/rpc", status: 429, msg: "refused: too many RPC calls from one address", limit: `rpc-proxy-${RATE_LIMIT_MAX}-calls-a-window`, visit: visitOf(req.headers) });
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32005, message: "Rate limit exceeded" }, id: null },
      { status: 429, headers: { "Retry-After": "2" } }
    );
  }

  try {

    // PERC-469: Optional ?network=mainnet|devnet query param lets Privy configure both
    // Solana chains through the same proxy without exposing any Helius API key client-side.
    // PERC-8308/PERC-8310: Network override is guarded — same-origin check + validateNetworkOverride()
    // prevents external callers from forcing mainnet routing to consume paid quota.
    const networkParam = req.nextUrl.searchParams.get("network");
    const networkOverride: "mainnet" | "devnet" | undefined =
      isAllowedOrigin(req) && networkParam === "mainnet" ? "mainnet"
      : isAllowedOrigin(req) && networkParam === "devnet" ? "devnet"
      : undefined;

    // PERC-8310: Validate network override before proceeding
    if (networkOverride !== undefined) {
      const authHeader = req.headers.get("x-internal-token");
      const networkError = validateNetworkOverride(networkOverride, authHeader);
      if (networkError) {
        return NextResponse.json(
          { jsonrpc: "2.0", error: { code: -32600, message: networkError.error }, id: null },
          { status: networkError.status }
        );
      }
    }

    if (Array.isArray(body)) {
      // --- Batch request handling ---
      if (body.length === 0) {
        return NextResponse.json(
          { jsonrpc: "2.0", error: { code: -32600, message: "Empty batch" }, id: null },
          { status: 400 }
        );
      }

      // Validate all requests, process valid ones with caching/dedup.
      // BUG 14: use Promise.allSettled (not Promise.all) so batch independence holds
      // even if something throws before processSingleRequest's own try/catch kicks in
      // (e.g. validateRequest throwing on a malformed item) — one bad item must not
      // discard the other ~19 good results with a single HTTP 500.
      const settled = await Promise.allSettled(
        body.map(async (item: Record<string, unknown>) => {
          const error = validateRequest(item);
          if (error) return error;
          return processSingleRequest(item as unknown as JsonRpcRequest, networkOverride);
        })
      );

      const results = settled.map((r, i) => {
        if (r.status === "fulfilled") return r.value;
        const item = body[i] as Record<string, unknown> | undefined;
        console.error(`[/api/rpc] batch item ${i} rejected:`, safeErrorText(r.reason, upstreamsFor(networkOverride)));
        return {
          jsonrpc: "2.0",
          error: { code: -32603, message: "Upstream RPC request failed" },
          id: (item?.id as unknown) ?? null,
        };
      });

      const allRateLimited = results.length > 0 && results.every(isRateLimitedResult);
      return NextResponse.json(results, { status: allRateLimited ? 429 : 200, ...(allRateLimited ? { headers: { "Retry-After": "5" } } : {}) });
    }

    // --- Single request handling ---
    const error = validateRequest(body as Record<string, unknown>);
    if (error) {
      const status = error.error.code === -32601 ? 403 : 400;
      return NextResponse.json(error, { status });
    }

    const result = await processSingleRequest(body as JsonRpcRequest, networkOverride);
    // JSON-RPC errors are application-level, not transport-level — always return HTTP 200.
    // Returning 400 for RPC errors breaks @solana/web3.js which treats non-2xx as network failures.
    // The one exception is a real rate limit from every upstream: HTTP 429, which web3.js handles as such (back-off).
    return NextResponse.json(result, { status: isRateLimitedResult(result) ? 429 : 200, ...(isRateLimitedResult(result) ? { headers: { "Retry-After": "5" } } : {}) });
  } catch (error) {
    console.error("[/api/rpc] Error:", safeErrorText(error));
    noteServer({ route: "/api/rpc", status: 500, msg: `proxy failed: ${safeErrorText(error)}`, visit: visitOf(req.headers) });
    return NextResponse.json(
      { jsonrpc: "2.0", error: { code: -32603, message: "Internal RPC proxy error" }, id: null },
      { status: 500 }
    );
  }
}

export async function GET(req: NextRequest) {
  // Admin-only live counters (per serverless instance): ?stats=1 + x-admin-secret.
  // Fails closed when ADMIN_API_SECRET is unset. The same numbers are logged once a minute
  // per instance as `[rpc-metrics]`, so verification does not depend on this route.
  if (req.nextUrl.searchParams.get("stats") === "1" && checkAdminSecret(req, "rpc_stats")) {
    return NextResponse.json(getRpcMetricsSnapshot(), { headers: { "Cache-Control": "no-store" } });
  }
  return NextResponse.json(
    { error: "RPC proxy only accepts POST requests" },
    { status: 405 }
  );
}
