/**
 * Event scrubber + shared Sentry options. Pure: imports nothing from @sentry, so it is safe
 * to load from any runtime and trivially unit-testable.
 */

const SENSITIVE_PARAM = /^(api[-_]?key|apikey|token|access[-_]?token|auth|key|secret|signature|sig)$/i;
const MAX_STRING = 2_000;
const MAX_EVENT_BYTES = 200_000;

/** Redact sensitive query params (and any inline `?api-key=` etc.) in a URL or path string. */
export function scrubUrl(url: string): string {
  const q = url.indexOf("?");
  if (q === -1) return url;
  const hashAt = url.indexOf("#", q);
  const query = url.slice(q + 1, hashAt === -1 ? undefined : hashAt);
  const rest = hashAt === -1 ? "" : url.slice(hashAt);
  const cleaned = query
    .split("&")
    .map((pair) => {
      const eq = pair.indexOf("=");
      const name = eq === -1 ? pair : pair.slice(0, eq);
      let decoded = name;
      try { decoded = decodeURIComponent(name); } catch { /* keep raw */ }
      return SENSITIVE_PARAM.test(decoded) ? `${name}=[redacted]` : pair;
    })
    .join("&");
  return `${url.slice(0, q + 1)}${cleaned}${rest}`;
}

/** Scrub sensitive params embedded in free text (error messages often embed RPC URLs). */
function scrubText(s: string): string {
  const t = s.replace(/([?&](?:api[-_]?key|apikey|token|access[-_]?token|key|secret)=)[^&\s"'#]+/gi, "$1[redacted]");
  return t.length > MAX_STRING ? `${t.slice(0, MAX_STRING)}...[truncated]` : t;
}

function walk(value: unknown, depth: number): unknown {
  if (typeof value === "string") return scrubText(value);
  if (depth > 8 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((v) => walk(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v, depth + 1);
  return out;
}

// Structural type: keeps this file free of @sentry imports.
export interface ScrubbableEvent {
  request?: {
    url?: string;
    query_string?: unknown;
    headers?: Record<string, string>;
    cookies?: unknown;
    data?: unknown;
  };
  message?: string;
  exception?: unknown;
  breadcrumbs?: unknown;
  extra?: unknown;
  contexts?: unknown;
  user?: unknown;
  [k: string]: unknown;
}

export function scrubEvent<T extends object>(event: T): T | null {
  const e = event as unknown as ScrubbableEvent;
  const req = e.request;
  if (req) {
    if (typeof req.url === "string") req.url = scrubUrl(req.url);
    if (req.query_string !== undefined) {
      delete req.query_string; // may carry api-key/token; the (scrubbed) url is enough
    }
    if (req.headers) {
      for (const h of Object.keys(req.headers)) {
        const l = h.toLowerCase();
        if (l === "authorization" || l === "cookie" || l === "set-cookie" || l === "x-obs-token" || l === "x-api-key" || l === "x-admin-secret") {
          delete req.headers[h];
        }
      }
    }
    delete req.cookies;
    if (req.data !== undefined) req.data = "[removed]";
  }
  if (typeof e.message === "string") e.message = scrubText(e.message);
  if (e.exception) e.exception = walk(e.exception, 0);
  if (e.extra) e.extra = walk(e.extra, 0);
  if (Array.isArray(e.breadcrumbs)) {
    e.breadcrumbs = (e.breadcrumbs as Array<{ data?: { url?: string } & Record<string, unknown> }>).slice(-30).map((b) => {
      const c = walk(b, 0) as { data?: { url?: unknown } };
      if (c?.data && typeof c.data.url === "string") c.data.url = scrubUrl(c.data.url);
      return c;
    });
  }
  // Last resort against giant payloads: drop the heavy optional parts.
  try {
    if (JSON.stringify(e).length > MAX_EVENT_BYTES) {
      delete e.extra;
      delete e.contexts;
      delete e.breadcrumbs;
    }
  } catch { /* unserialisable: leave as is */ }
  return event;
}

/**
 * Noise that would burn the 5k errors/month free quota without telling us anything:
 *  - ResizeObserver loop: benign browser warning, not a bug.
 *  - User rejected / closed the wallet prompt: user action, not a failure.
 *  - AbortError: our own fetch cancellation on navigation/unmount.
 */
export const IGNORE_ERRORS: Array<string | RegExp> = [
  /ResizeObserver loop/i,
  /User rejected the request/i,
  /WalletSignTransactionError: User rejected/i,
  /AbortError/,
  /The user aborted a request/i,
];

export type ObsEnvInput = {
  dsn?: string;
  obsEnv?: string;
  network?: string;
  release?: string;
};

/** null = Sentry stays completely off (no DSN). */
export function buildSentryOptions(input: ObsEnvInput) {
  const dsn = input.dsn?.trim();
  if (!dsn) return null;
  const network = input.network?.trim() === "devnet" ? "devnet" : input.network?.trim() === "mainnet" ? "mainnet" : "unknown";
  const environment = input.obsEnv?.trim() || (network === "devnet" ? "devnet" : "production");
  return {
    dsn,
    release: input.release?.trim() || undefined,
    environment,
    sampleRate: 1.0,
    tracesSampleRate: 0.02,
    sendDefaultPii: false,
    ignoreErrors: IGNORE_ERRORS,
    initialScope: { tags: { component: "app", network } },
  };
}
