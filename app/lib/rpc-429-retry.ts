/**
 * Retry a single RPC call that was refused for rate (HTTP 429 / "too many requests"), with backoff.
 * A Retry-After the error carries (retryAfterMs, or headers / response.headers) is a floor for the wait,
 * capped so a hostile header cannot park a request. Any other error is thrown at once.
 */
const RATE_LIMIT_RE = /(?<!\d)429(?!\d)|too many requests|rate.?limit|max usage reached/i;

export function isRateLimitError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  // The route's own deadline text ("Operation timed out after <ms>ms") is never a refusal, whatever digits <ms> holds.
  if (/timed out after/i.test(msg)) return false;
  return RATE_LIMIT_RE.test(msg);
}

function retryAfterHintMs(e: unknown): number {
  if (!e || typeof e !== "object") return 0;
  const o = e as { retryAfterMs?: unknown; headers?: unknown; response?: { headers?: unknown } };
  if (typeof o.retryAfterMs === "number" && o.retryAfterMs > 0) return o.retryAfterMs;
  const h = (o.headers ?? o.response?.headers) as { get?: (k: string) => string | null } | undefined;
  const raw = h && typeof h.get === "function" ? h.get("retry-after") : null;
  if (!raw) return 0;
  const t = raw.trim();
  if (/^\d+$/.test(t)) return Number(t) * 1000;
  const at = Date.parse(t);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 0;
}

export async function withRateLimitRetry<T>(
  fn: () => Promise<T>,
  opts: { attempts?: number; baseMs?: number; maxWaitMs?: number; deadlineAt?: number } = {},
): Promise<T> {
  const attempts = opts.attempts ?? 3;
  const baseMs = opts.baseMs ?? 500;
  const maxWaitMs = opts.maxWaitMs ?? 8_000;
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i >= attempts || !isRateLimitError(e)) throw e;
      const wait = Math.min(Math.max(baseMs * 2 ** (i - 1), retryAfterHintMs(e)), maxWaitMs);
      // RC8.5: a total deadline; a wait that would end past it is not started, the 429 is surfaced now.
      if (opts.deadlineAt !== undefined && Date.now() + wait > opts.deadlineAt) throw e;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}
