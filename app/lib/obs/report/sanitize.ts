/**
 * What a report may carry, and nothing else. Used by the browser before it sends, by the server route again, and (bundled to plain JS) by the
 * inbox worker and the collector: whoever receives a report never trusts the sender.
 * Kept: page, time, build, browser kind, a random visit id, what was said, which request failed and how, a transaction signature.
 * Never kept: keys, signed messages, e-mail or internet addresses, query strings; wallet and account addresses are cut to 4 and 4 characters.
 */
import { scrubClientText } from "../client-error";

export const KINDS = ["error", "rejection", "boundary", "shown", "press", "request", "ws", "slow", "server"] as const;
export type ObsKind = (typeof KINDS)[number];
export const LEVELS = ["error", "warn", "info"] as const;
export type ObsLevel = (typeof LEVELS)[number];

export interface ObsRequest { path: string; method?: string; status?: number; ms?: number; rpc?: string }
export interface ObsEvent {
  t: number; kind: ObsKind; level: ObsLevel; msg: string; page?: string;
  /** how many times since the last send */ n?: number;
  stack?: string; req?: ObsRequest; /** requests that failed shortly before */ reqs?: ObsRequest[];
  action?: string; stage?: string; code?: string; sig?: string; limit?: string; ms?: number; visit?: string;
}
export interface ObsBatch { v: 1; src: "browser" | "server"; visit: string; build: string; browser: string; events: ObsEvent[] }

export const MAX_BATCH_BODY = 16_000;
export const MAX_EVENTS = 25;

/** exactly an account or wallet address (32-44 base58 characters, both cases or a digit): cut to 4 and 4. Longer runs (signatures, keys) are left to the redaction */
const ADDRESS = /(?<![A-Za-z0-9+=])(?=[1-9A-HJ-NP-Za-km-z]*[1-9])([1-9A-HJ-NP-Za-km-z]{32,44})(?![A-Za-z0-9+=])/g;
export const shortAddresses = (s: string): string => s.replace(ADDRESS, (a) => `${a.slice(0, 4)}…${a.slice(-4)}`);
/** control characters that could forge a log line, colour a terminal or split a token: newlines too */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const HIDDEN = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
/** RPC providers put the key in the path: the whole path goes */
const PROVIDER = /((?:helius-rpc\.com|rpcpool\.com|alchemy\.com|alchemyapi\.io|quiknode\.pro|infura\.io|ankr\.com|triton\.one|syndica\.io|drpc\.org|blockdaemon\.com|chainstack\.com|getblock\.io)(?::\d+)?)\/[^\s"'<>)\]]+/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** lists of bytes however they are written, also when cut short: 1,2,3 · "0":65,"1":174 · <Buffer 41 ae> */
const BYTE_LIST = /(?:(?:["']\d{1,4}["']\s*:\s*)?\b\d{1,3}\s*,\s*){15,}(?:(?:["']\d{1,4}["']\s*:\s*)?\d{1,3})?|(?:\b[0-9a-f]{2}[ ,]+){15,}[0-9a-f]{2}\b/gi;
/** base64 of a transaction, a signed message or a key: a long run with upper, lower and a digit that no account address is */
const RUN = /[A-Za-z0-9+/]{40,}={0,2}|[A-Za-z0-9+/]{43}=/g;
const hideRuns = (s: string): string => s.replace(RUN, (r) => (/[A-Z]/.test(r) && /[a-z]/.test(r) && /\d/.test(r) && (r.length > 44 || /[+/=]/.test(r)) ? "[redacted]" : r));
/** an address after a route word (/trade/<address>): shortened before the run above takes the whole path */
const IN_PATH = /(?<=\/[a-z][a-z0-9._-]{0,40}\/)(?=[1-9A-HJ-NP-Za-km-z]*[1-9])[1-9A-HJ-NP-Za-km-z]{32,44}(?![A-Za-z0-9+=])/g;
const short = (a: string): string => `${a.slice(0, 4)}…${a.slice(-4)}`;
const unpercent = (s: string): string => s.replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } });

/** one line of safe text */
export function cleanText(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  const one = unpercent(raw.slice(0, max * 8).replace(HIDDEN, "")).replace(HIDDEN, "").replace(CONTROL, " ")
    .replace(PROVIDER, "$1/[path]").replace(BYTE_LIST, "[redacted]").replace(UUID, "[redacted]").replace(IN_PATH, short);
  return scrubClientText(shortAddresses(hideRuns(one)), max * 2).replace(CONTROL, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
/** stack frames keep their line breaks */
const cleanStack = (raw: unknown): string => (typeof raw === "string" ? raw.slice(0, 4000).split("\n").slice(0, 6).map((l) => cleanText(l, 200)).join("\n").slice(0, 700) : "");

/** a path of a page or a request: no host, query or hash */
export function cleanPath(raw: unknown): string {
  if (typeof raw !== "string") return "";
  let p = raw.slice(0, 600).split(/[?#]/)[0]!;
  const m = /^[a-z][a-z0-9+.-]{1,10}:\/\/([^/]*)(\/.*)?$/i.exec(p);
  if (m) p = `${m[1]!.replace(/^.*@/, "")}${m[2] ?? "/"}`;
  return cleanText(p, 120);
}

const num = (v: unknown, max: number): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(Math.round(v), max) : undefined);
const word = (v: unknown, max: number): string | undefined => { const s = cleanText(v, max); return s || undefined; };
export const isVisit = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{8,32}$/.test(v);
const isSig = (v: unknown): v is string => typeof v === "string" && /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(v);

function cleanRequest(raw: unknown): ObsRequest | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>, path = cleanPath(r.path);
  if (!path) return undefined;
  const out: ObsRequest = { path };
  // an HTTP status, or a socket close code (1006)
  const method = word(r.method, 8), status = num(r.status, 4999), ms = num(r.ms, 3_600_000), rpc = word(r.rpc, 80);
  if (method) out.method = method; if (status !== undefined) out.status = status; if (ms !== undefined) out.ms = ms; if (rpc) out.rpc = rpc;
  return out;
}

export function cleanEvent(raw: unknown, now = Date.now()): ObsEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const msg = cleanText(r.msg, 300);
  if (!msg) return null;
  const kind = (KINDS as readonly string[]).includes(r.kind as string) ? (r.kind as ObsKind) : "error";
  const level = (LEVELS as readonly string[]).includes(r.level as string) ? (r.level as ObsLevel) : "error";
  // a sender's clock is believed back as far as a report can wait (a browser's queue, the inbox while the collector is off) and a few minutes ahead
  const t = typeof r.t === "number" && Number.isFinite(r.t) && r.t > now - 15 * 86_400_000 && r.t < now + 300_000 ? Math.round(r.t) : now;
  const out: ObsEvent = { t, kind, level, msg };
  const page = cleanPath(r.page), n = num(r.n, 100_000), stack = cleanStack(r.stack), req = cleanRequest(r.req), ms = num(r.ms, 3_600_000);
  if (page) out.page = page; if (n !== undefined && n > 1) out.n = n; if (stack) out.stack = stack; if (req) out.req = req; if (ms !== undefined) out.ms = ms;
  if (Array.isArray(r.reqs)) { const reqs = r.reqs.slice(0, 5).map(cleanRequest).filter((x): x is ObsRequest => !!x); if (reqs.length) out.reqs = reqs; }
  for (const k of ["action", "stage", "code", "limit"] as const) { const v = word(r[k], k === "action" ? 80 : 40); if (v) out[k] = v; }
  if (isSig(r.sig)) out.sig = r.sig;
  if (isVisit(r.visit)) out.visit = r.visit;
  return out;
}

/** null = not a report */
export function cleanBatch(raw: unknown, now = Date.now()): ObsBatch | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || !Array.isArray(r.events)) return null;
  const events = r.events.slice(0, MAX_EVENTS).map((e) => cleanEvent(e, now)).filter((e): e is ObsEvent => !!e);
  if (!events.length) return null;
  const src = r.src === "server" ? "server" : "browser";
  return { v: 1, src, visit: isVisit(r.visit) ? r.visit : "", build: cleanText(r.build, 40), browser: cleanText(r.browser, 30), events };
}
