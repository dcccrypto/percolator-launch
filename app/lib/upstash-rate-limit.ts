/**
 * upstash-rate-limit.ts
 *
 * Shared Upstash Redis + in-memory fallback rate limiter factory.
 *
 * Primary: Upstash Redis + @upstash/ratelimit (UPSTASH_REDIS_REST_URL /
 *          UPSTASH_REDIS_REST_TOKEN env vars must be set).
 * Fallback: in-memory sliding window (dev / CI / when Redis is unconfigured).
 *           Per-serverless-instance — not suitable for horizontal mainnet scaling.
 *
 * Replaces code that was duplicated across per-route limiter modules.
 *
 * Usage:
 *   const limiter = createUpstashRateLimiter({ limit: 60, windowMs: 60_000, prefix: "rl:my-route" });
 *   const result = await limiter.check("127.0.0.1");
 *   if (!result.allowed) return NextResponse.json({ error: "Rate limited" }, { status: 429 });
 */

import { Ratelimit } from "@upstash/ratelimit";
import * as Sentry from "@sentry/nextjs";
import { askStore, limitStore, STORE_AWAY_MS, STORE_TIMEOUT_MS } from "./limit-store";

// ── Types ──────────────────────────────────────────────────────────────────

export interface UpstashRateLimiterOptions {
  /** Max requests allowed per window. */
  limit: number;
  /** Window duration in milliseconds. */
  windowMs: number;
  /** Redis key prefix (e.g. "rl:devnet-fund"). Must be unique per limiter. */
  prefix: string;
  /** Callers the in-memory fallback can hold at once (default 500). When it is full, a new caller is refused: give a route that a whole crowd uses room for all of it. */
  maxKeys?: number;
  /**
   * For routes that give something away: while a configured store is away, refuse instead of counting per instance
   * (many instances would each hand out the whole allowance). Without a configured store (local, CI) nothing changes.
   */
  closedWhenAway?: boolean;
}

export interface RateLimitResult {
  allowed: boolean;
  /** Requests remaining in current window. */
  remaining: number;
  /** Seconds until rate-limit resets (for Retry-After / X-RateLimit-Reset). */
  retryAfterSecs: number;
}

export interface UpstashRateLimiter {
  /**
   * Count `cost` units against `key` (default 1). A JSON-RPC batch passes its
   * entry count so N batched calls consume N units, not one (S3-C4).
   */
  check(key: string, cost?: number): Promise<RateLimitResult>;
}

// ── Factory ────────────────────────────────────────────────────────────────

export function createUpstashRateLimiter(
  options: UpstashRateLimiterOptions
): UpstashRateLimiter {
  const { limit, windowMs, prefix, maxKeys = 500, closedWhenAway = false } = options;

  // Lazy-init Upstash limiter (singleton per factory call)
  let _ratelimit: Ratelimit | null | undefined;

  function getUpstashLimiter(): Ratelimit | null {
    if (_ratelimit !== undefined) return _ratelimit;
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) {
      _ratelimit = null;
      return null;
    }
    try {
      const redis = limitStore(url, token);
      _ratelimit = new Ratelimit({
        redis,
        limiter: Ratelimit.slidingWindow(limit, `${windowMs / 1000} s`),
        prefix,
        analytics: false,
        timeout: STORE_TIMEOUT_MS,
      });
      return _ratelimit;
    } catch {
      _ratelimit = null;
      return null;
    }
  }

  // In-memory sliding-window fallback
  const localMap = new Map<string, number[]>();
  // Cap map size to prevent unbounded growth under distributed attacks.
  // Similar to memory-rate-limit.ts evictionThreshold (500).
  const MAP_SIZE_CAP = maxKeys;
  // when full, the whole map is read at most once a second, so a flood of new addresses does not make every request read all of it
  let sweptAt = -Infinity, earliestExpiry = 0;

  function checkLocal(rateKey: string, cost: number): RateLimitResult {
    const now = Date.now();
    const windowStart = now - windowMs;

    const timestamps = (localMap.get(rateKey) ?? [])
      .filter((t) => t > windowStart);

    if (timestamps.length === 0) {
      localMap.delete(rateKey);
    }

    // Rejected calls must never extend the stored history.
    if (timestamps.length + cost > limit) {
      const retryAfterSecs = timestamps.length > 0
        ? Math.max(1, Math.ceil(
            (timestamps[0] + windowMs - now) / 1000
          ))
        : Math.max(1, Math.ceil(windowMs / 1000));

      return {
        allowed: false,
        remaining: Math.max(0, limit - timestamps.length),
        retryAfterSecs,
      };
    }

    // Preserve active rate-limit history: never evict active keys.
    if (timestamps.length === 0 && localMap.size >= MAP_SIZE_CAP) {
      if (now - sweptAt >= 1_000 || now < sweptAt) {
        sweptAt = now;
        earliestExpiry = now + windowMs;
        for (const [key, history] of localMap) {
          const recent = history.filter((t) => t > windowStart);

          if (recent.length === 0) {
            localMap.delete(key);
          } else {
            if (recent.length !== history.length) localMap.set(key, recent);
            earliestExpiry = Math.min(earliestExpiry, recent[0]! + windowMs);
          }
        }
      }

      // Capacity exhausted: fail closed for previously unseen keys.
      if (localMap.size >= MAP_SIZE_CAP) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSecs: Math.max(
            1,
            Math.ceil((earliestExpiry - now) / 1000)
          ),
        };
      }
    }

    for (let i = 0; i < cost; i++) {
      timestamps.push(now);
    }

    localMap.set(rateKey, timestamps);

    return {
      allowed: true,
      remaining: Math.max(0, limit - timestamps.length),
      retryAfterSecs: timestamps.length > 0
        ? Math.max(0, Math.ceil(
            (timestamps[0] + windowMs - now) / 1000
          ))
        : 0,
    };
  }

  // Alert once per process (production only) when this limiter degrades to the
  // per-instance in-memory fallback. Previously this happened SILENTLY when
  // Upstash was unconfigured, so a misconfigured deploy lost GLOBAL rate limiting
  // with no signal (limits still apply per-instance, but not across the fleet).
  // Making it loud means a degraded deploy can no longer ship unnoticed.
  let _degradedAlerted = false;
  function alertDegradedOnce(reason: string): void {
    if (_degradedAlerted || process.env.NODE_ENV !== "production") return;
    _degradedAlerted = true;
    const msg =
      `[rate-limit] ${prefix}: DEGRADED to per-instance in-memory limiting (${reason}). ` +
      `Rate limits are NOT enforced globally across serverless instances until Upstash ` +
      `(UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN) is configured.`;
    console.error(msg);
    try { Sentry.captureMessage(msg, "error"); } catch { /* best-effort */ }
  }

  const refused = (): RateLimitResult => ({ allowed: false, remaining: 0, retryAfterSecs: Math.ceil(STORE_AWAY_MS / 1000) });

  return {
    async check(key: string, cost: number = 1): Promise<RateLimitResult> {
      // A non-integer / non-positive cost is treated as 1, never 0, so a caller
      // bug can't turn the limiter into a no-op.
      const units = Number.isInteger(cost) && cost > 0 ? cost : 1;
      const limiter = getUpstashLimiter();

      if (limiter) {
        try {
          const result = await askStore(() =>
            units === 1 ? limiter.limit(key) : limiter.limit(key, { rate: units }));
          return {
            allowed: result.success,
            remaining: result.remaining,
            retryAfterSecs: Math.max(
              0,
              Math.ceil((result.reset - Date.now()) / 1000)
            ),
          };
        } catch (err) {
          // Redis/network error — closed, or the per-instance in-memory fallback.
          console.warn(
            `[rate-limit] ${prefix}: Redis error, ${closedWhenAway ? "refusing until it answers" : "falling back to in-memory limiter (per-instance only)"}.`,
            err instanceof Error ? err.message : err,
          );
          alertDegradedOnce("Redis unreachable");
          return closedWhenAway ? refused() : checkLocal(key, units);
        }
      }

      // a store that is set up but could not even be opened (a bad URL) is away too
      if (closedWhenAway && process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
        alertDegradedOnce("Redis could not be opened");
        return refused();
      }

      // limiter === null → Upstash is not configured.
      alertDegradedOnce("Upstash not configured");
      return checkLocal(key, units);
    },
  };
}
