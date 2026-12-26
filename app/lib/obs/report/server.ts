/**
 * What our own routes refuse or fail at, sent to the same place as the browser's reports. Runs in the Node runtime only.
 * The same thing is counted and sent in batches. Where OBS_SINK_URL and OBS_SINK_KEY are set it is stored there; it is always one log line too.
 * Off unless LEAN_ERROR_FALLBACK=1. Never throws, never delays an answer.
 */
import { after } from "next/server";
import { cleanEvent, MAX_EVENTS, type ObsBatch, type ObsEvent } from "./sanitize";

export const sinkConfig = (env: NodeJS.ProcessEnv = process.env): { url: string; key: string } | null => {
  const url = env.OBS_SINK_URL?.trim().replace(/\/+$/, ""), key = env.OBS_SINK_KEY?.trim();
  return url && key && /^(https:\/\/|http:\/\/(127\.0\.0\.1|localhost)(:|\/|$))/.test(url) ? { url, key } : null;
};
export const serverObsOn = (env: NodeJS.ProcessEnv = process.env): boolean => env.LEAN_ERROR_FALLBACK === "1";
const build = (): string => process.env.VERCEL_GIT_COMMIT_SHA?.slice(0, 9) || process.env.NEXT_PUBLIC_BUILD_SHA || process.env.VERCEL_DEPLOYMENT_ID || "";

/** true = stored. A batch that was not is the caller's to keep */
export async function toSink(batch: ObsBatch, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const sink = sinkConfig(env);
  if (!sink) return false;
  try {
    const r = await fetch(`${sink.url}/server`, { method: "POST", headers: { "content-type": "application/json", "x-obs-key": sink.key }, body: JSON.stringify(batch), signal: AbortSignal.timeout(3_000), cache: "no-store" });
    return r.ok;
  } catch { return false; }
}

interface Waiting { ev: ObsEvent; n: number }
const SEND_EVERY_MS = 5_000;
const waiting = new Map<string, Waiting>();
const logged = new Map<string, number>();
let scheduled = false, lastSend = 0;
export const resetServerObs = (): void => { waiting.clear(); logged.clear(); scheduled = false; lastSend = 0; };

export async function flushServer(): Promise<void> {
  scheduled = false;
  if (!sinkConfig()) return void waiting.clear(); // the log line above is all there is
  lastSend = Date.now();
  // everything that waits, a batch at a time: a burst of a hundred visitors is a hundred visitors
  for (let left = 8; left && waiting.size; left--) {
    const taken = [...waiting.entries()].slice(0, MAX_EVENTS);
    for (const [k] of taken) waiting.delete(k);
    const ok = await toSink({ v: 1, src: "server", visit: "", build: build(), browser: "", events: taken.map(([, w]) => (w.n > 1 ? { ...w.ev, n: w.n } : w.ev)) });
    // kept for the next failure's turn, bounded
    if (!ok) { for (const [k, w] of taken) if (waiting.size < 200) waiting.set(k, { ev: w.ev, n: w.n + (waiting.get(k)?.n ?? 0) }); return; }
  }
}

export interface ServerEvent {
  /** the route, as a path */ route: string; msg: string; status?: number; level?: "error" | "warn" | "info";
  /** which limit refused it */ limit?: string; rpc?: string; ms?: number; visit?: string | null;
}

/** returns the send it started, for a runtime with its own "keep alive until" (middleware); null = nothing new to wait for */
export function noteServer(e: ServerEvent): Promise<void> | null {
  try {
    if (!serverObsOn()) return null;
    const ev = cleanEvent({
      t: Date.now(), kind: "server", level: e.level ?? (e.status !== undefined && e.status < 500 && e.status !== 429 ? "warn" : "error"), msg: e.msg,
      req: { path: e.route, ...(e.status !== undefined ? { status: e.status } : {}), ...(e.rpc ? { rpc: e.rpc } : {}), ...(e.ms !== undefined ? { ms: e.ms } : {}) },
      ...(e.limit ? { limit: e.limit } : {}), ...(e.visit ? { visit: e.visit } : {}),
    });
    if (!ev) return null;
    const minute = Math.floor(ev.t / 60_000), key = `${minute}|${ev.req?.path}|${ev.req?.status}|${ev.limit}|${ev.req?.rpc}|${ev.msg.replace(/\d+/g, "#")}|${ev.visit}`;
    const had = waiting.get(key);
    if (had) had.n++; else if (waiting.size < 200) waiting.set(key, { ev, n: 1 });
    if (!logged.has(key)) {
      logged.set(key, minute);
      if (logged.size > 500) for (const [k, m] of logged) if (m < minute) logged.delete(k);
      console.warn("[obs]", JSON.stringify(ev));
    }
    if (scheduled || !sinkConfig()) return null;
    scheduled = true;
    // one round in five seconds at most, after the answer has gone out: a route that fails steadily must not use up the free store
    const run = new Promise<void>((r) => setTimeout(r, Math.max(200, lastSend + SEND_EVERY_MS - Date.now()))).then(flushServer).catch(() => {});
    try { after(() => run); } catch { /* outside a request (tests, middleware): the timer still runs */ }
    return run;
  } catch { return null; /* reporting must never break a route */ }
}

/** the visit that asked, when the browser said */
export const visitOf = (h: { get(n: string): string | null }): string | null => h.get("x-visit");

/**
 * A route handler whose 4xx, 5xx, thrown errors and slow answers are recorded. The reason is read from the answer's own "error" field.
 * `export const GET = observed("/api/lean/x", handler)`.
 */
export function observed<A extends unknown[]>(route: string, handler: (...args: A) => Promise<Response> | Response, slowMs = 8_000): (...args: A) => Promise<Response> {
  return async (...args: A) => {
    if (!serverObsOn()) return handler(...args);
    const t0 = Date.now(), head = (args[0] as { headers?: { get(n: string): string | null } } | undefined)?.headers, visit = head ? visitOf(head) : null;
    let res: Response;
    try { res = await handler(...args); } catch (e) {
      noteServer({ route, status: 500, msg: `threw: ${(e as Error)?.message ?? e}`, ms: Date.now() - t0, visit });
      throw e;
    }
    const ms = Date.now() - t0;
    if (res.status >= 400) {
      const why = await res.clone().json().then((j: { error?: unknown }) => (typeof j?.error === "string" ? j.error : typeof (j?.error as { message?: unknown })?.message === "string" ? (j.error as { message: string }).message : ""), () => "");
      noteServer({ route, status: res.status, msg: why || `answered ${res.status}`, ms, visit });
    } else if (ms > slowMs) noteServer({ route, status: res.status, level: "warn", msg: "slow answer", ms, visit });
    return res;
  };
}
