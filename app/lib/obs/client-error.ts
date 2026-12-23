/**
 * Browser-error fallback while Sentry cannot take events (free quota used up). Pure helpers shared by the browser reporter and the server route.
 * A report carries only: kind, a scrubbed message, the top stack frames with file URLs cut to their path, and the page path. No wallet address,
 * key, signature, e-mail, query string, cookie or IP ever leaves the browser, and the server scrubs again (it never trusts the client).
 * Switch: build env NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 (browser) and server env LEAN_ERROR_FALLBACK=1; either missing = nothing is sent / the route answers 404.
 */
import { IGNORE_ERRORS } from "./scrub";

export const MAX_REPORT_BODY = 4_000;
export const KINDS = ["error", "rejection", "boundary"] as const;
export type ClientErrorKind = (typeof KINDS)[number];
export interface ClientErrorReport { kind: ClientErrorKind; message: string; stack: string; page: string }

/** a long base58 / hex / base64-ish run (addresses 32-44, signatures 64-88, keys, tokens) */
const LONG_TOKEN = /[1-9A-HJ-NP-Za-km-z]{32,}|\b(?:0x)?[0-9a-fA-F]{32,}\b|[A-Za-z0-9_-]{40,}/g;
/** base64 with + and / (needs all of upper, lower and a digit, so plain paths are not hit) */
const BASE64 = /(?=[A-Za-z0-9+/]*[A-Z])(?=[A-Za-z0-9+/]*[a-z])(?=[A-Za-z0-9+/]*\d)[A-Za-z0-9+/]{44,}={0,2}/g;
const JWT = /\beyJ[\w-]+\.[\w-]+\.[\w-]+/g;
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
const IPV4 = /\b\d{1,3}(?:\.\d{1,3}){3}\b/g;
const IPV6 = /\b(?:[0-9a-fA-F]{1,4}:){3,7}[0-9a-fA-F]{1,4}\b/g;
/** any scheme (http, wss, ...) */
const URL_RE = /\b[a-z][a-z0-9+.-]{1,10}:\/\/[^\s"'<>)]+/gi;
/** a query string on anything else (a relative url): name=value runs after a ? */
const QUERY = /\?[\w.%~-]+=[^\s"'<>)]*/g;
const SECRET_KV = /\b(session|sid|token|secret|password|passwd|pass|auth|authorization|bearer|api[-_]?key|key|sig|signature|jwt|cookie)\b(\s*[=:]\s*)[^\s,;"'<>)]+/gi;
const BEARER = /\bBearer\s+\S+/gi;
/** control, zero-width and bidi characters: removed FIRST so they cannot split a token and hide it from the rules below */
const INVISIBLE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;

/** cut one URL to origin + path: no query, no hash, no credentials */
function cutUrl(u: string): string {
  try { const x = new URL(u); return `${x.protocol}//${x.host.replace(/^.*@/, "")}${x.pathname}`; } catch { return u.split(/[?#]/)[0]!; }
}

/** plain text safe to log: URLs cut to path, secrets, e-mails, IPs and long tokens removed, invisible characters and mentions removed, bounded */
export function scrubClientText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(INVISIBLE, "")
    .replace(URL_RE, cutUrl)
    .replace(QUERY, "")
    .replace(JWT, "[redacted]")
    .replace(BEARER, "Bearer [redacted]")
    .replace(SECRET_KV, "$1$2[redacted]")
    .replace(EMAIL, "[email]")
    .replace(IPV6, "[ip]")
    .replace(IPV4, "[ip]")
    .replace(LONG_TOKEN, "[redacted]")
    .replace(BASE64, "[redacted]")
    .replace(/@/g, "@\u200b")
    .slice(0, max);
}

/** the page as a route pattern: the first path segment, deeper segments (market, trader, ...) replaced by :id, no query or hash */
export function scrubPage(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const path = scrubClientText(raw.replace(INVISIBLE, "").split(/[?#]/)[0]!.slice(0, 200), 200).replace(/\s+/g, " ");
  const [first, ...rest] = path.split("/").filter(Boolean);
  if (!first) return "/";
  const head = /^[A-Za-z][A-Za-z-]{0,24}$/.test(first) ? first : ":id";
  return `/${head}${rest.length ? "/:id" : ""}`;
}

const ignored = (msg: string) => IGNORE_ERRORS.some((r) => (typeof r === "string" ? msg.includes(r) : r.test(msg)));

/** null = not worth reporting (noise: wallet prompt rejected, ResizeObserver, aborted fetch) or not usable */
export function cleanReport(raw: unknown): ClientErrorReport | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const message = scrubClientText(typeof r.message === "string" ? r.message : "", 300).replace(/\s+/g, " ").trim();
  if (!message || ignored(typeof r.message === "string" ? r.message : message)) return null;
  const frames = (typeof r.stack === "string" ? r.stack : "").split("\n").slice(0, 6).join("\n");
  const kind = (KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as ClientErrorKind) : "error";
  return { kind, message, stack: scrubClientText(frames, 700), page: scrubPage(r.page) };
}

/** same error again = same key, whichever path reported it (message + first frame line, digits dropped so counters and ids do not make new keys) */
export function fingerprint(r: ClientErrorReport): string {
  return `${r.message}|${r.stack.split("\n")[1] ?? ""}`.replace(/\d+/g, "#").slice(0, 200);
}

/** browser-side limits: 5 reports per page load, the same error only once */
export function makeBrowserLimiter(max = 5): (r: ClientErrorReport) => boolean {
  const seen = new Set<string>();
  return (r) => {
    if (seen.size >= max) return false;
    const f = fingerprint(r);
    if (seen.has(f)) return false;
    seen.add(f); return true;
  };
}

export function toReport(e: unknown, kind: ClientErrorKind, page: string): unknown {
  const err = e as { message?: unknown; stack?: unknown } | null;
  const message = typeof e === "string" ? e : typeof err?.message === "string" ? err.message : "";
  return { kind, message: message || "unknown error", stack: typeof err?.stack === "string" ? err.stack : "", page };
}
