/**
 * What a visitor sees go wrong, sent to us. Inert unless NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 at build time.
 *
 * Sources: errors and warnings that are shown on the page (watched in the DOM, so a new box is covered without a new call), uncaught errors,
 * failed or slow requests and sockets, refused or failed presses (notePress), and a first page that takes long.
 * The same thing again is counted, not sent again each time. A report goes to our own route; when that fails (the site itself is the problem)
 * to a second address (NEXT_PUBLIC_OBS_BEACON_URL); when both fail it is kept in this browser and sent later. Nothing here may ever throw.
 */
import { IGNORE_ERRORS } from "../scrub";
import { COUNT_PATH } from "../steps";
import { cleanEvent, MAX_BATCH_BODY, MAX_EVENTS, type ObsBatch, type ObsEvent, type ObsRequest } from "./sanitize";

export const PRIMARY = "/api/lean/client-error";
const QUEUE_KEY = "obs.queue", VISIT_KEY = "obs.visit";
const FIRST_SEND_MS = 1_000, REPEAT_SEND_MS = 30_000, RETRY_MS = 30_000;
const SLOW_REQUEST_MS = 8_000, HUNG_REQUEST_MS = 12_000, SLOW_PAGE_MS = 5_000, SLOW_LOAD_MS = 8_000;
const MAX_KINDS_PER_PAGE = 150, MAX_QUEUED = 40, GIVE_UP = 50;

export const obsOn = (): boolean => process.env.NEXT_PUBLIC_LEAN_ERROR_FALLBACK === "1" && typeof window !== "undefined";
const second = (): string => process.env.NEXT_PUBLIC_OBS_BEACON_URL ?? "";
/** a whole commit id reads like a secret to the scrubber, and arrives as "[redacted]": twelve digits name the build as well */
const build = (): string => (process.env.NEXT_PUBLIC_SENTRY_RELEASE || process.env.NEXT_PUBLIC_BUILD_SHA || process.env.NEXT_PUBLIC_BUILD_DEPLOYMENT || "").replace(/^([0-9a-f]{12})[0-9a-f]{28}$/i, "$1");

interface Entry { ev: ObsEvent; /** not yet sent */ unsent: number; sent: boolean }
interface State {
  entries: Map<string, Entry>; recent: Array<ObsRequest & { at: number }>;
  timer: ReturnType<typeof setTimeout> | null; due: number; visit: string; primaryDown: boolean; /** the last send reached neither address */ allDown: boolean; sending: boolean; failed: Map<string, number>;
  native: typeof fetch | null; installed: boolean;
}
const fresh = (): State => ({ entries: new Map(), recent: [], timer: null, due: 0, visit: "", primaryDown: false, allDown: false, sending: false, failed: new Map(), native: null, installed: false });
/** one state per page, whichever chunk asks */
const state = (): State => { const w = window as unknown as { __percObs?: State }; return (w.__percObs ??= fresh()); };

export function visitId(): string {
  const s = state();
  if (s.visit) return s.visit;
  try { const was = sessionStorage.getItem(VISIT_KEY); if (was && /^[a-f0-9]{16}$/.test(was)) return (s.visit = was); } catch { /* storage off */ }
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  try { sessionStorage.setItem(VISIT_KEY, id); } catch { /* storage off */ }
  return (s.visit = id);
}

/** the kind of browser, never the whole user agent */
export function browserKind(ua: string): string {
  const where = /iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "desktop";
  const which = /Phantom/i.test(ua) ? "phantom" : /Solflare/i.test(ua) ? "solflare" : /Edg\//.test(ua) ? "edge" : /Firefox|FxiOS/.test(ua) ? "firefox" : /Chrome|CriOS/.test(ua) ? "chrome" : /Safari/.test(ua) ? "safari" : "other";
  return `${which}-${where}`;
}

// ---------------------------------------------------------------- taking events in
const keyOf = (e: ObsEvent): string => `${e.kind}|${e.level}|${e.msg.replace(/\d+/g, "#")}|${e.page ?? ""}|${e.action ?? ""}|${e.stage ?? ""}|${e.code ?? ""}|${e.req?.path ?? ""}|${e.req?.status ?? ""}`;

/** requests that failed in the last minute: the likely "why" of what is shown now */
const lately = (now: number): ObsRequest[] => state().recent.filter((r) => now - r.at < 60_000).slice(-5).map(({ at: _at, ...r }) => r);

export function obsReport(raw: Partial<ObsEvent> & { kind: ObsEvent["kind"]; msg: string }): void {
  try {
    if (!obsOn()) return;
    const s = state(), now = Date.now();
    const reqs = raw.kind === "shown" || raw.kind === "press" || raw.kind === "error" || raw.kind === "rejection" || raw.kind === "boundary" || raw.kind === "slow" ? lately(now) : [];
    const ev = cleanEvent({ t: now, page: window.location.pathname, ...(reqs.length ? { reqs } : {}), ...raw }, now);
    if (!ev) return;
    const key = keyOf(ev), had = s.entries.get(key);
    if (had) { had.unsent++; if (ev.reqs) had.ev.reqs = ev.reqs; if (ev.sig) had.ev.sig = ev.sig; had.ev.t = now; schedule(had.sent ? REPEAT_SEND_MS : FIRST_SEND_MS); return; }
    if (s.entries.size >= MAX_KINDS_PER_PAGE) return;
    s.entries.set(key, { ev, unsent: 1, sent: false });
    schedule(FIRST_SEND_MS);
  } catch { /* reporting must never break the app */ }
}

/** uncaught errors: the same noise list as Sentry (a closed wallet window, ResizeObserver, aborted reads) */
export function noteError(e: unknown, kind: "error" | "rejection" | "boundary" = "error"): void {
  try {
    if (!obsOn()) return;
    const err = e as { message?: unknown; stack?: unknown } | null;
    const msg = typeof e === "string" ? e : typeof err?.message === "string" ? err.message : "unknown error";
    if (IGNORE_ERRORS.some((r) => (typeof r === "string" ? msg.includes(r) : r.test(msg)))) return;
    obsReport({ kind, level: "error", msg, ...(typeof err?.stack === "string" ? { stack: err.stack } : {}) });
  } catch { /* never */ }
}

/** a press that was refused or failed: never filtered as noise, a declined wallet is one of the things we count */
export function notePress(p: { action: string; msg: string; stage?: string; code?: string | number | null; sig?: string; level?: "error" | "warn" }): void {
  try {
    obsReport({ kind: "press", level: p.level ?? "warn", msg: p.msg, action: p.action, ...(p.stage ? { stage: p.stage } : {}), ...(p.code !== undefined && p.code !== null ? { code: String(p.code) } : {}), ...(p.sig ? { sig: p.sig } : {}) });
  } catch { /* a press is never stopped by its record */ }
}

function noteRequest(r: ObsRequest, why: string, level: "error" | "warn", kind: "request" | "ws" = "request"): void {
  const s = state();
  s.recent.push({ ...r, at: Date.now() }); if (s.recent.length > 12) s.recent.shift();
  obsReport({ kind, level, msg: why, req: r });
}

// ---------------------------------------------------------------- sending
function schedule(ms: number): void {
  const s = state(), at = Date.now() + ms;
  if (s.timer && s.due <= at) return;
  if (s.timer) clearTimeout(s.timer);
  s.due = at;
  s.timer = setTimeout(() => { s.timer = null; void flush(); }, ms);
}

/** the next batch of what has not been sent; marks it sent */
function take(): ObsBatch | null {
  const events: ObsEvent[] = [];
  for (const x of state().entries.values()) {
    if (!x.unsent) continue;
    events.push(x.unsent > 1 ? { ...x.ev, n: x.unsent } : x.ev);
    x.unsent = 0; x.sent = true;
    if (events.length >= MAX_EVENTS) break;
  }
  if (!events.length) return null;
  return { v: 1, src: "browser", visit: visitId(), build: build(), browser: browserKind(navigator.userAgent), events };
}
/** batches that fit the size cap */
function split(b: ObsBatch): string[] {
  const body = JSON.stringify(b);
  if (body.length < MAX_BATCH_BODY / 2 || b.events.length === 1) return body.length < MAX_BATCH_BODY ? [body] : [];
  const h = Math.ceil(b.events.length / 2);
  return [...split({ ...b, events: b.events.slice(0, h) }), ...split({ ...b, events: b.events.slice(h) })];
}

async function post(url: string, body: string, type: string): Promise<boolean> {
  const f = state().native ?? fetch;
  const stop = new AbortController(), t = setTimeout(() => stop.abort(), 6_000);
  try {
    const r = await f(url, { method: "POST", headers: { "content-type": type }, body, keepalive: true, signal: stop.signal, ...(url.startsWith("http") ? { mode: "cors" as const, credentials: "omit" as const } : {}) });
    // the route's own "this report is no good": the second address would say the same
    return r.ok || r.status === 400 || r.status === 413;
  } catch { return false; } finally { clearTimeout(t); }
}
/** our route first; the second address when that fails. text/plain there: no preflight, and sendBeacon can do the same */
async function deliver(body: string): Promise<boolean> {
  const s = state();
  if (await post(PRIMARY, body, "application/json")) { s.primaryDown = false; return true; }
  s.primaryDown = true;
  return !!second() && post(second(), body, "text/plain");
}

const readQueue = (): string[] => { try { const q = JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]"); return Array.isArray(q) ? q.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
const writeQueue = (q: string[]): void => { try { if (q.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(q.slice(-MAX_QUEUED))); else localStorage.removeItem(QUEUE_KEY); } catch { /* storage off or full */ } };

export async function flush(): Promise<void> {
  if (!obsOn()) return;
  const s = state();
  if (s.sending) return schedule(FIRST_SEND_MS);
  s.sending = true;
  try {
    // written down first, taken out only when it has arrived: a page that closes mid-send loses nothing
    const b = take();
    if (b) writeQueue([...readQueue(), ...split(b)]);
    let held = readQueue(); // where storage is off, this is empty and the batch goes straight out
    if (!held.length && b) held = split(b);
    for (const body of held) {
      if (await deliver(body)) { s.allDown = false; s.failed.delete(body); drop(body); continue; }
      s.allDown = true;
      // one that is never taken must not hold up the rest for ever: to the back, and given up on after many tries
      const times = (s.failed.get(body) ?? 0) + 1;
      s.failed.set(body, times);
      drop(body);
      if (times < GIVE_UP) writeQueue([...readQueue(), body]);
      schedule(RETRY_MS);
      break;
    }
    if ([...s.entries.values()].some((x) => x.unsent)) schedule(FIRST_SEND_MS);
  } catch { /* never */ } finally { s.sending = false; }
}
const drop = (body: string): void => { const q = readQueue(), i = q.indexOf(body); if (i >= 0) { q.splice(i, 1); writeQueue(q); } };

/** the page is going away: no time to wait for an answer */
function flushNow(): void {
  try {
    const s = state();
    for (let b = take(); b; b = take()) {
      for (const body of split(b)) {
        // sendBeacon says only that it took the bytes: with both addresses gone, keep them for the next visit
        if (s.allDown || navigator.onLine === false) { writeQueue([...readQueue(), body]); continue; }
        const to = s.primaryDown && second() ? second() : PRIMARY;
        const sent = navigator.sendBeacon?.(to, new Blob([body], { type: to === PRIMARY ? "application/json" : "text/plain" }));
        if (!sent) writeQueue([...readQueue(), body]);
      }
    }
  } catch { /* never */ }
}

// ---------------------------------------------------------------- watching the network
/** other people's beacons and pictures are not our failures */
const NOT_OURS = /(google-analytics|googletagmanager|analytics\.google|cloudflareinsights|vercel-insights|\/_vercel\/|sentry\.io|fonts\.g|walletconnect\.(?:com|org)\/(?:w3m|v1)|challenges\.cloudflare)/i;

/** the RPC method names in a request to our proxy: names only, never the parameters */
function rpcNames(body: unknown): string | undefined {
  if (typeof body !== "string" || body.length > 100_000) return undefined;
  try {
    const j = JSON.parse(body) as unknown, all = (Array.isArray(j) ? j : [j]).map((x) => (x as { method?: unknown })?.method).filter((m): m is string => typeof m === "string" && /^[A-Za-z]{3,40}$/.test(m));
    return [...new Set(all)].slice(0, 4).join(",") || undefined;
  } catch { return undefined; }
}

function wrapFetch(): void {
  const s = state(), native = window.fetch.bind(window);
  s.native = native;
  window.fetch = async function obsFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let url: URL | null = null;
    try { url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.href); } catch { /* leave it to fetch */ }
    if (!url || !/^https?:$/.test(url.protocol) || url.pathname === PRIMARY || url.pathname === COUNT_PATH /* a count must carry no visit id */ || (second() && url.href.startsWith(second())) || NOT_OURS.test(url.href)) return native(input, init);
    const same = url.origin === window.location.origin;
    let sent = init;
    // our own routes learn which visit asked, so that their side of a failure is found with it
    try { if (same && url.pathname.startsWith("/api/") && typeof input === "string") { const h = new Headers(init?.headers); h.set("x-visit", visitId()); sent = { ...init, headers: h }; } } catch { sent = init; }
    const method = (init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET")).toUpperCase();
    const at: ObsRequest = { path: same ? url.pathname : `${url.host}${url.pathname}`, method, ...(url.pathname === "/api/rpc" ? { rpc: rpcNames(init?.body) } : {}) };
    const t0 = Date.now();
    let hung = false;
    const watch = setTimeout(() => { hung = true; noteRequest({ ...at, ms: Date.now() - t0 }, `no answer after ${HUNG_REQUEST_MS / 1000} s`, "warn"); }, HUNG_REQUEST_MS);
    try {
      const res = await native(input, sent);
      const ms = Date.now() - t0;
      // a token picture that is not there is not an error
      if (res.status >= 400 && !(res.status === 404 && /icon|logo|\.(png|jpe?g|svg|webp)$/i.test(url.pathname))) noteRequest({ ...at, status: res.status, ms }, res.status === 429 ? "refused: too many requests" : `answered ${res.status}`, res.status >= 500 || res.status === 429 ? "error" : "warn");
      else if (ms > SLOW_REQUEST_MS && !hung) noteRequest({ ...at, status: res.status, ms }, "slow answer", "warn");
      return res;
    } catch (e) {
      const name = (e as { name?: string })?.name ?? "Error", why = (init?.signal?.reason as { name?: string } | undefined)?.name ?? name;
      // left the page or a newer read replaced this one: not a failure
      const timedOut = why === "TimeoutError" || (name === "AbortError" && Date.now() - t0 >= SLOW_PAGE_MS);
      if (name !== "AbortError" || timedOut) noteRequest({ ...at, status: 0, ms: Date.now() - t0 }, timedOut ? "timed out" : "no connection", "error");
      throw e;
    } finally { clearTimeout(watch); }
  };
}

function wrapWebSocket(): void {
  const Native = window.WebSocket;
  if (!Native) return;
  window.WebSocket = new Proxy(Native, {
    construct(target, args: [string | URL, (string | string[])?], made) {
      const ws = Reflect.construct(target, args, made) as WebSocket;
      try {
        const host = new URL(String(args[0]), window.location.href).host, t0 = Date.now();
        let opened = false, closing = false;
        ws.addEventListener("open", () => { opened = true; });
        const close = ws.close.bind(ws);
        ws.close = (...a: Parameters<WebSocket["close"]>) => { closing = true; close(...a); };
        ws.addEventListener("close", (e) => {
          if (closing || e.code === 1000 || e.code === 1001 || document.visibilityState === "hidden") return;
          noteRequest({ path: host, method: "WS", status: e.code, ms: Date.now() - t0 }, opened ? "connection dropped" : "could not connect", "warn", "ws");
        });
      } catch { /* the socket itself is what matters */ }
      return ws;
    },
  });
}

// ---------------------------------------------------------------- watching the page
/** everything that says something went wrong. Notice marks itself with data-obs; "off" = a standing banner that is no failure */
const RED = '[data-obs="error"],[role="alert"],[data-kind="error"],[data-kind="bad"],[data-testid$="-error"],[data-testid$="-failed"],[data-testid$="-refused"]';
/** the calm lines that still mean something is wrong: busy, trying again, old prices, a list not read, why a button cannot be pressed */
const CALM = '[data-obs="warn"],[data-testid="lean-unavailable"],[data-testid="lean-loading-slow"],[data-testid="lean-updating"],[data-testid$="-retrying"],[data-testid$="-unread"],[data-testid$="-stopped"],[data-testid="seat-stop"],[data-testid="lean-ticket-block"],[data-testid="lean-ticket-blocked"],[data-testid="launch-problems"]';
export const SHOWN = `${RED},${CALM}`;

function watchPage(): void {
  const said = new WeakMap<Element, string>();
  let loadingSince: number | null = null, loadingSaid = false, slowTimer: ReturnType<typeof setTimeout> | null = null, scanTimer: ReturnType<typeof setTimeout> | null = null;
  const scan = () => {
    scanTimer = null;
    try {
      for (const el of Array.from(document.querySelectorAll(SHOWN))) {
        if (el.closest('[data-obs="off"]') || el.id === "__next-route-announcer__" || el.parentElement?.closest(SHOWN)) continue;
        if (typeof (el as HTMLElement).checkVisibility === "function" && !(el as HTMLElement).checkVisibility()) continue;
        const text = (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
        const was = said.get(el);
        // a count-down or an age in the same box is the same message
        if (!text) { said.delete(el); continue; }
        const same = text.replace(/\d+/g, "#");
        if (was === same) continue;
        said.set(el, same);
        const warn = el.getAttribute("data-obs") === "warn" || (el.getAttribute("data-obs") !== "error" && el.matches(CALM));
        obsReport({ kind: "shown", level: warn ? "warn" : "error", msg: text, action: el.getAttribute("data-testid") ?? el.closest("[data-testid]")?.getAttribute("data-testid") ?? undefined });
      }
      // every Lean page's own skeleton: lean-loading, lean-trade-loading, lean-markets-loading, ...
      const loading = !!document.querySelector('[data-testid^="lean-"][data-testid$="-loading"],[data-obs-loading]');
      if (loading && loadingSince === null) {
        loadingSince = Date.now(); loadingSaid = false;
        slowTimer = setTimeout(() => { loadingSaid = true; obsReport({ kind: "slow", level: "warn", msg: `page still loading after ${SLOW_PAGE_MS / 1000} s`, ms: SLOW_PAGE_MS }); }, SLOW_PAGE_MS);
      } else if (!loading && loadingSince !== null) {
        if (slowTimer) clearTimeout(slowTimer);
        if (loadingSaid) obsReport({ kind: "slow", level: "info", msg: "page loaded late", ms: Date.now() - loadingSince });
        loadingSince = null;
      }
    } catch { /* never */ }
  };
  const later = () => { scanTimer ??= setTimeout(scan, 250); };
  new MutationObserver(later).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-obs", "data-kind", "role", "data-testid"] });
  later();
}

function watchLoad(): void {
  const look = () => setTimeout(() => {
    const nav = performance.getEntriesByType?.("navigation")?.[0] as PerformanceNavigationTiming | undefined;
    if (nav && nav.duration > SLOW_LOAD_MS) obsReport({ kind: "slow", level: "warn", msg: "page load took long", ms: nav.duration });
  }, 0);
  if (document.readyState === "complete") look(); else window.addEventListener("load", look, { once: true });
}

/** once per page, from instrumentation-client.ts, before the app's own code reads fetch or WebSocket */
export function installReporter(): void {
  try {
    if (!obsOn()) return;
    const s = state();
    if (s.installed) return;
    s.installed = true;
    window.addEventListener("error", (ev) => noteError(ev.error ?? ev.message, "error"));
    window.addEventListener("unhandledrejection", (ev) => noteError(ev.reason, "rejection"));
    window.addEventListener("pagehide", flushNow);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") flushNow(); });
    window.addEventListener("online", () => schedule(FIRST_SEND_MS));
    wrapFetch(); wrapWebSocket(); watchPage(); watchLoad();
    if (readQueue().length) schedule(FIRST_SEND_MS);
  } catch { /* reporting must never break the app */ }
}
