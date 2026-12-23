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
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
const URL_RE = /\bhttps?:\/\/[^\s"'<>)]+/gi;

/** cut one URL to origin + path: no query, no hash, no credentials, and no api-key style path segment */
function cutUrl(u: string): string {
  try { const x = new URL(u); return `${x.origin}${x.pathname}`; } catch { return u.split(/[?#]/)[0]!; }
}

/** plain text safe to log: URLs cut to path, e-mails and long tokens removed, control characters and mentions removed, bounded */
export function scrubClientText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw
    .replace(URL_RE, cutUrl)
    .replace(EMAIL, "[email]")
    .replace(LONG_TOKEN, "[redacted]")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/@/g, "@\u200b")
    .slice(0, max);
}

/** the page as a path only (a trader or market address in the path is removed by the token rule) */
export function scrubPage(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const p = raw.split(/[?#]/)[0]!.slice(0, 200);
  return scrubClientText(p, 120).replace(/\s+/g, " ");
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

/** same error again = same key (message + first frame line, digits dropped so counters and ids do not make new keys) */
export function fingerprint(r: ClientErrorReport): string {
  return `${r.kind}|${r.message}|${r.stack.split("\n")[1] ?? ""}`.replace(/\d+/g, "#").slice(0, 200);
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
