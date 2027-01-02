/**
 * Cold-start snapshot of the Lean app's first reads (ux-speed-1223).
 *
 * A cold page makes ~6 JSON-RPC calls one after the other (genesis hash -> mint -> slot -> three program scans -> two account batches), each a round trip
 * through /api/rpc: 3-4 s before the first market row. The SERVER runs the same reads once (`buildSnapshot`, cached by the CDN for a few seconds, shared by
 * every visitor) and records every JSON-RPC answer under the key `method:params`. The page asks for that one file from an inline <head> script, in parallel
 * with the JS, and `replayFetch` answers the page's first reads from it: the same code runs on the same bytes, only the round trips are gone.
 *
 * What it must never do: serve a read that something is about to SIGN on. Three switches end the replay for good (until a reload):
 *   1. the first pointer / key / touch event of the page (every wallet action starts with one; programmatic sends do not exist),
 *   2. `invalidateReads()` (every send, manual refresh and action calls it, see poll.ts),
 *   3. age: a snapshot is used for at most MAX_AGE_MS after the page received it.
 * Anything the snapshot does not hold (wallet-specific reads, other params) goes to the network as before.
 *
 * VISITORS (no wallet connected): nothing can be signed, so the page's repeated reads keep coming from this file too (`setVisitorReads`), asked for again when the copy
 * it has is older than ROLL_MS. An idle visitor costs one cached file per poll instead of 15 to 40 RPC calls a minute. It ends the moment a wallet is connected.
 */

import { keepFile } from "./kept";
import type { Picture } from "@/lib/tv/lean/picture";

/** the trending list of /create, asked for by the <head> script too */
export const QUALIFYING_PATH = "/api/lean/qualifying";
/** what was traded in 24 h, which the market list is ordered by: asked for by the <head> script on /markets (early-paint.ts takeEarlyStats) */
export const STATS_PATH = "/api/lean/index-stats";
/** the file the page asks for */
export const SNAPSHOT_PATH = "/api/lean/snapshot";
/** pages that read more than the market list have a file of their own, which also holds the market list */
export const SNAPSHOT_PAGES = ["create"] as const;
export type SnapshotPage = (typeof SNAPSHOT_PAGES)[number];
export const snapshotPage = (pathname: string): SnapshotPage | null => SNAPSHOT_PAGES.find((p) => `${pathname}/`.startsWith(`/${p}/`)) ?? null;
export const snapshotUrl = (pathname: string): string => { const p = snapshotPage(pathname); return p ? `${SNAPSHOT_PATH}?page=${p}` : SNAPSHOT_PATH; };
/** the page's first reads happen within a few seconds of load; after this the snapshot is not used any more */
export const MAX_AGE_MS = 10_000;
/** only plain reads whose answer is the same JSON for everyone are recorded */
export const RECORDED_METHODS: ReadonlySet<string> = new Set(["getAccountInfo", "getMultipleAccounts", "getProgramAccounts", "getSlot", "getGenesisHash", "getMinimumBalanceForRentExemption"]);
/** a hard cap on what one snapshot may hold (a runaway builder must not make a multi-MB file) */
export const MAX_SNAPSHOT_BYTES = 4_000_000;

export interface Snapshot {
  v: 1;
  /** server time the reads were made (ms) */
  at: number;
  /** `method:params` -> the JSON-RPC `result` of that call */
  entries: Record<string, unknown>;
  /** the RPC refused some of the page's own reads: the page asks for those itself, and a complete file is better while it is fresh enough */
  partial?: true;
  /** the list of price feeds (GET /api/lean/feeds) of the same moment: which of the markets are token markets, and their names */
  feeds?: Record<string, unknown>;
  /** this device's time at which the reads were made, set on a file as it arrives (by the <head> script, or `requestFile`). The server never sends it */
  seenAt?: number;
  /** name and price on chain of the markets that trade, for the trade page's frame while the app starts (market-heads.ts), and the market /trade opens on. To look at only */
  heads?: Record<string, MarketHead>;
  first?: string;
  /** the same for the markets that are not on offer (a link leads to them all the same) */
  more?: Record<string, MarketHead>;
  /** the first rows of the market list, for the frame the server draws (components/lean/app/markets/EarlyRows). To look at only */
  rows?: EarlyRow[];
  /** the same for the start page */
  home?: EarlyRow[];
  /** where each market's bars come from (early-bars.ts). The server's own: no answer carries it */
  hist?: Record<string, [path: string, mark: number | null]>;
}
/** the word on a market that a link leads to and the site does not list */
export const NOT_LISTED = "Not listed";
/** k = address, n = name, p = one token's price as the list writes it, c = our own 24 h change ("" = not known) */
export interface EarlyRow { k: string; n: string; p: string; c?: string }
/** n = the name as the page writes it, p = one token's price as the page writes it ("" = too old to show); then `o` is that old price and `q` the word that says so. l = the highest leverage */
export interface MarketHead { n: string; p: string; o?: string; q?: string; l?: string }
/** GET /api/lean/snapshot?head=<market>: what the trade page's frame draws, about 1 KB. c = our own 24 h change, pts = the points of our own 24 h price line in a 100 x 40 box */
export interface HeadFile { v: 1; at: number; seenAt?: number; head?: MarketHead & { k: string; c?: string; pts?: string } }

/** GET /api/lean/snapshot?bars=<market>: the newest bars of the chart's own history as a drawing, 2 to 5 KB. `at` = when they were read from their source. No `pic` = no bars. To look at only */
export interface BarsFile { v: 1; at: number; seenAt?: number; k?: string; kind?: "dex" | "index"; pic?: Picture }
/** GET /api/lean/snapshot?funds=1: the insurance funds as /stake lists them, for its first picture (stake-first.ts): k = market, n = name, m = what the fund holds, s = its share of the fees, as the page writes them. `more` = how many funds the page has on top of these, `away` = how many wait behind the press. To look at only */
export interface FundsFile { v: 1; at: number; seenAt?: number; funds?: { k: string; n: string; m: string; s: string }[]; away?: number; more?: number; unread?: true }
/** bars read longer ago than this are not drawn at all; younger ones are drawn with the time they were read */
export const BARS_MAX_AGE_MS = 15 * 60_000;
/** our own price line stands in for the bars once it is known that there are none, or when they are not here after this long */
export const LINE_WAIT_MS = 1_500;

const sortKeys = (v: unknown): unknown => {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sortKeys(x)]));
  return v;
};
/** the same call gives the same key on the server and in the page: method + params with object keys sorted */
export const rpcKey = (method: string, params: unknown): string => `${method}:${JSON.stringify(sortKeys(params ?? []))}`;

type RpcItem = { jsonrpc?: string; id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
const parseBody = (init?: RequestInit): unknown => { if (typeof init?.body !== "string") return undefined; try { return JSON.parse(init.body); } catch { return undefined; } };

/** Wrap a fetch so every successful recorded-method answer is stored in `into` (server side: the builder's connection). The answer is passed on unchanged. */
export function recordingFetch(inner: typeof fetch, into: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await inner(input, init);
    const body = parseBody(init);
    if (body === undefined || !res.ok) return res;
    try {
      const reqs = (Array.isArray(body) ? body : [body]) as RpcItem[];
      const json = (await res.clone().json()) as RpcItem | RpcItem[];
      const outs = Array.isArray(json) ? json : [json];
      for (const q of reqs) {
        if (typeof q.method !== "string" || !RECORDED_METHODS.has(q.method)) continue;
        const o = outs.find((x) => x && x.id === q.id);
        if (o && o.error === undefined && o.result !== undefined) into[rpcKey(q.method, q.params)] = o.result;
      }
    } catch { /* an answer that is not JSON-RPC is not recorded */ }
    return res;
  }) as typeof fetch;
}

/**
 * The page side: answers a JSON-RPC call from the snapshot while `usable()` says so, else (and for every call it does not hold) calls `inner`.
 * A batch is served only when EVERY item is held; otherwise the whole batch goes on unchanged (never a partial answer to merge).
 */
export function replayFetch(inner: typeof fetch, snapshot: () => Snapshot | null | Promise<Snapshot | null>, usable: () => boolean, onHit?: (n: number) => void): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const snap = await snapshot();
    const body = snap && usable() ? parseBody(init) : undefined;
    if (snap && body !== undefined) {
      const reqs = (Array.isArray(body) ? body : [body]) as RpcItem[];
      const outs: RpcItem[] = [];
      for (const q of reqs) {
        const hit = q && typeof q.method === "string" && RECORDED_METHODS.has(q.method) ? snap.entries[rpcKey(q.method, q.params)] : undefined;
        if (hit === undefined) break;
        outs.push({ jsonrpc: "2.0", id: q.id, result: hit });
      }
      if (outs.length === reqs.length && reqs.length > 0) {
        onHit?.(outs.length);
        return new Response(JSON.stringify(Array.isArray(body) ? outs : outs[0]), { status: 200, headers: { "content-type": "application/json", "x-lean-snapshot": "1" } });
      }
    }
    return inner(input, init);
  }) as typeof fetch;
}

/** a snapshot answer shape check: anything else is dropped, never replayed */
export function parseSnapshot(j: unknown): Snapshot | null {
  const s = j as Partial<Snapshot> | null;
  if (!s || s.v !== 1 || typeof s.at !== "number" || !s.entries || typeof s.entries !== "object" || Array.isArray(s.entries)) return null;
  return s as Snapshot;
}

// ------------------------------------------------------------------------------------------------ page state
interface BootGlobal { snap?: Promise<unknown>; ask?: () => void; manifest?: Promise<unknown> }
const BOOT = "__LEAN_BOOT__";
const boot = (): BootGlobal | undefined => (typeof window === "undefined" ? undefined : (window as unknown as Record<string, BootGlobal | undefined>)[BOOT]);

/** this device's time at which a file's reads were made */
export const readsAt = (snap: Snapshot, now: number = Date.now()): number => Math.min(now, typeof snap.seenAt === "number" ? snap.seenAt : snap.at);
/** the <head> script's file, however old; for the last list a page shows when nothing newer comes (look.ts) */
export async function bootFileAnyAge(): Promise<Snapshot | null> { return parseSnapshot(await Promise.resolve(bootSnap()).catch(() => null)); }
/** the server's file, asked for to be LOOKED at, however old it is. null = no file. Whoever asks while it is on its way gets that one */
const asking = new Map<string, Promise<Snapshot | null>>();
export function requestFile(url: string): Promise<Snapshot | null> {
  let p = asking.get(url);
  if (!p) { asking.set(url, (p = readFile(url))); void p.finally(() => asking.delete(url)); }
  return p;
}
/** the file the <head> script has coming. Where that script left the request to the app (a visitor's /portfolio and /create: their first picture draws nothing from it), the first to take it up asks */
function bootSnap(): Promise<unknown> | undefined {
  const b = boot();
  if (b?.ask) {
    b.ask();
    // on its way like any other: whoever asks for this file meanwhile (useLook's retry, after 2 s without a list) is handed this one and not a second copy
    const url = snapshotUrl(window.location.pathname), p = Promise.resolve(b.snap).then(parseSnapshot, () => null);
    asking.set(url, p); void p.finally(() => asking.delete(url));
  }
  return b?.snap;
}
async function readFile(url: string): Promise<Snapshot | null> {
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(8_000) });
    const snap = r.ok ? parseSnapshot(await r.json()) : null;
    if (!snap) return null;
    snap.seenAt = Date.now() - Math.max(0, fileAge(r, snap));
    keepFile(snap, snap.seenAt);
    return snap;
  } catch { return null; }
}
/** the page file the <head> script asked for, for looking at only (first-look.ts); null = none, or its reads are too old */
export async function bootFile(): Promise<Snapshot | null> { const s = parseSnapshot(await Promise.resolve(bootSnap()).catch(() => null)); return s && Date.now() - readsAt(s) < MAX_TOTAL_AGE_MS ? s : null; }

let current: Snapshot | null = null;
let receivedAt = 0;
let disarmed = false;
let armedFor: object | null = null;
let hits = 0;
/** the file is still on its way (the <head> script started it): a first read waits for it, at most WAIT_MS, instead of starting the slow chain */
let pending: Promise<void> | null = null;
export const WAIT_MS = 2_000;

/** the replay ends for the rest of this page load (an action started, or a read was refreshed on purpose) */
export function disarmSnapshot(refresh = false): void {
  const had = !disarmed && hits > 0;
  disarmed = true; current = null;
  // data the page already holds came from the file (up to ~MAX_AGE + the CDN's age old): one live refresh of what is on screen, so a gesture or the
  // timeout never leaves it waiting for the next poll (10-60 s). Not on an epoch end: that is a send or refresh, which refreshes its own reads.
  if (refresh && had) { try { onEnd?.(); } catch { /* a refresh hook must never break a click */ } }
}
let onEnd: (() => void) | null = null;
/** the page's "refresh everything on screen" (SWR mutate); set once by the shared connection */
export function setReplayEndHandler(fn: (() => void) | null): void { onEnd = fn; }
/** also capped by the server time of the reads: a late-loading page does not extend the file's life past MAX_TOTAL_AGE_MS */
export const MAX_TOTAL_AGE_MS = 40_000;
export const snapshotUsable = (now: number = Date.now()): boolean => !disarmed && !!current && now - receivedAt < MAX_AGE_MS && now - readsAt(current, now) < MAX_TOTAL_AGE_MS;

// ------------------------------------------------------------------------------------------------ visitors (no wallet)
/** reads made within this time of the last file use that file */
export const ROLL_MS = 15_000;
/** how old the data of a visitor's read may be when the read starts: the file's own age when it was asked for, and the time that copy is used again */
export const VISITOR_FILE_AGE_MS = MAX_TOTAL_AGE_MS + ROLL_MS;
/** a read waits this long for the file, then asks the network */
const ROLL_WAIT_MS = 4_000;
/** after a failed request for the file the page uses the network for this long */
const ROLL_RETRY_MS = 30_000;
let visitor = false;
let rollEpoch: () => number = () => 0;
let roll: { snap: Snapshot; got: number; url: string; epoch: number } | null = null;
let rollBusy: { url: string; p: Promise<Snapshot | null> } | null = null;
let rollFailedAt = -Infinity;

/** no wallet is connected (true) or one is (false). Returns true when this call ended the visitor mode: the caller then drops its shared reads, so nothing older than the connection is left. */
export function setVisitorReads(on: boolean): boolean {
  const ended = visitor && !on;
  visitor = on;
  if (!on) roll = null;
  return ended;
}

/** how old the reads in a file are, by the servers' clocks (Date + Age): a wrong clock on this device neither hides old prices nor refuses every file */
const fileAge = (r: Response, snap: Snapshot): number => { const date = Date.parse(r.headers.get("date") ?? ""); return Number.isFinite(date) ? date + Number(r.headers.get("age") ?? 0) * 1_000 - snap.at : 0; };

async function visitorSnapshot(): Promise<Snapshot | null> {
  if (!visitor || typeof window === "undefined") return null;
  const url = snapshotUrl(window.location.pathname), now = Date.now();
  if (roll && roll.url === url && roll.epoch === rollEpoch() && now - roll.got < ROLL_MS) return roll.snap;
  if (now - rollFailedAt < ROLL_RETRY_MS) return null;
  if (rollBusy?.url !== url) {
    const p = (async () => {
      const epoch = rollEpoch();
      try {
        const r = await fetch(url, { signal: AbortSignal.timeout(8_000) });
        const snap = r.ok ? parseSnapshot(await r.json()) : null;
        if (!snap || fileAge(r, snap) >= MAX_TOTAL_AGE_MS) { rollFailedAt = Date.now(); return null; }
        keepFile(snap, now - Math.max(0, fileAge(r, snap)));
        if (visitor) roll = { snap, got: now, url, epoch }; // from when it was ASKED for: a file that arrives slowly has aged meanwhile
        return snap;
      } catch { rollFailedAt = Date.now(); return null; } finally { rollBusy = null; }
    })();
    rollBusy = { url, p };
  }
  return Promise.race([rollBusy!.p, new Promise<null>((r) => setTimeout(() => r(null), ROLL_WAIT_MS))]);
}

/** test seam */
export function __resetSnapshotForTest(): void { asking.clear(); visitor = false; roll = null; rollBusy = null; rollFailedAt = -Infinity; current = null; receivedAt = 0; disarmed = false; armedFor = null; hits = 0; pending = null; checkers.length = 0; }
export function __setSnapshotForTest(s: Snapshot | null, at: number): void { current = s; receivedAt = at; disarmed = false; }

/**
 * Browser: start listening for the first user gesture (disarms the replay) and pick up the file the <head> script began fetching (or ask for the one it left to us). Idempotent per page.
 * `epoch` reads poll.ts's counter: any `invalidateReads()` after arming ends the replay.
 */
export function armSnapshot(epoch: () => number): void {
  if (typeof window === "undefined" || typeof window.addEventListener !== "function" || armedFor === window) return; // no real window (a test stub): never armed
  armedFor = window; rollEpoch = epoch;
  const e0 = epoch();
  const check = () => { if (epoch() !== e0) disarmSnapshot(); };
  const events = ["pointerdown", "pointerup", "click", "focusin", "keydown", "touchstart", "wheel"] as const;
  const off = () => { disarmSnapshot(true); for (const ev of events) window.removeEventListener(ev, off, true); };
  for (const ev of events) window.addEventListener(ev, off, { capture: true, passive: true });
  // the epoch is checked on every use as well (usable below), so a send that began with no gesture still ends it
  checkers.push(check);
  const p = bootSnap();
  if (p) pending = p.then((j) => { const s = parseSnapshot(j); if (s) setTimeout(() => keepFile(s, readsAt(s)), 0); if (s && !disarmed) { current = s; receivedAt = Date.now(); setTimeout(() => { if (current === s) disarmSnapshot(true); }, MAX_AGE_MS + 50); } }).catch(() => {}).finally(() => { pending = null; });
}
const checkers: (() => void)[] = [];

/** the fetch for the page's shared Connection: replay in front of `inner` (the batching transport) */
export function pageSnapshotFetch(inner: typeof fetch): typeof fetch {
  const cold = async (): Promise<Snapshot | null> => {
    if (!current && pending && !disarmed) await Promise.race([pending, new Promise<void>((r) => setTimeout(r, WAIT_MS))]);
    return current;
  };
  const first = replayFetch(inner, cold, () => { for (const c of checkers) c(); return snapshotUsable(); }, (n) => { hits += n; });
  // `visitor` is asked again after the file arrived: a wallet connected in between gets a live answer
  const rolling = replayFetch(inner, visitorSnapshot, () => visitor);
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    for (const c of checkers) c();
    if (visitor) await cold(); // the head script's file first; which of the two answers is decided once it is here (or late)
    return visitor && !pending && !snapshotUsable() ? rolling(input, init) : first(input, init);
  }) as typeof fetch;
}

/** the manifest the <head> script began fetching (consumed once); null = none, fetch it as usual */
export async function takeBootManifest(): Promise<unknown | null> {
  const p = boot()?.manifest; if (!p) return null;
  const b = boot()!; b.manifest = undefined; // once: a retry after a failed load must fetch again
  try { return (await p) ?? null; } catch { return null; }
}

/** a JS string literal that is also safe inside an inline <script> (no "</script>", no "<!--") */
const js = (v: string): string => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * Part of the <head> script: writes the market's name and price into the trade page's frame (components/lean/app/trade/TradeFrame.tsx: [data-early]) when the page file arrives; the frame may
 * come later (the HTML is streamed), so it looks again for a few seconds. Text only (textContent). A file older than a page accepts writes nothing.
 */
const PAINT = `b.paint=function(){var s=b.file,m,h,e,i,a,f,j,v;`
  // /create (components/lean/app/CreateFrame): the trending list's first rows, text only. 0 = the frame or the answer is not there yet
  + `if(/^\\/create\\/?$/.test(location.pathname)){var c=document.querySelectorAll("[data-early-tokens]"),n,L;if(/[?&]mint=/.test(location.search)){for(n=0;n<c.length;n++)c[n].style.display="none";return c.length}var t=Date.now()-b.trendAt<30000&&b.trending&&b.trending.early;if(!t||!t.length||!c.length)return 0;`
  // the HTML holds the frame twice while it is streamed (the route's loading page and the page's own), one of them out of sight: each is filled by its own count
  + `for(n=0;n<c.length;n++){L=c[n].querySelectorAll("[data-early-token]");for(i=0;i<L.length;i++){a=L[i];h=t[i];if(!h||!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(h.m)){a.style.display="none";continue}a.style.display="";f=a.querySelectorAll("[data-early]");for(j=0;j<f.length;j++){m=f[j].getAttribute("data-early");if(m==="i"){f[j].setAttribute("data-letter",(/[A-Za-z0-9]/.exec(h.s)||["?"])[0].toUpperCase());if(!f[j].firstChild){v=document.createElement("img");v.alt="";v.width=v.height=32;v.className="absolute inset-0 h-full w-full rounded-full object-cover";v.onerror=function(){this.remove()};v.src="/api/lean/token-icon/"+h.m;f[j].appendChild(v)}continue}f[j].textContent=h[m]||"";if(m==="c"&&h.d)f[j].setAttribute("data-dir",h.d)}`
  + `v=a.querySelector("[data-early-pick]");v.setAttribute("data-mint",h.m);v.setAttribute("aria-label","Pick "+h.s);v.setAttribute("aria-pressed",String(b.picked===h.m))}}return document.readyState==="loading"?0:c.length}`
  // /stake (components/lean/app/StakeFrame): the insurance funds' rows with the time they were read, text only. Older than a page accepts: nothing is written
  + `if(/^\\/stake\\/?$/.test(location.pathname)){var F=b.fundsIn;if(!F||!F.funds||!F.funds.length||!(Date.now()-(F.seenAt||F.at)<${MAX_TOTAL_AGE_MS}))return 1;var B=document.querySelectorAll("[data-early-funds]"),n,k;t=new Date(F.seenAt||F.at);`
  + `for(n=0;n<B.length;n++){e=B[n].querySelectorAll("[data-early-fund]");for(i=0;i<e.length;i++){a=e[i];h=F.funds[i];a.style.display=h?"":"none";if(!h)continue;f=a.querySelectorAll("[data-early]");for(j=0;j<f.length;j++){k=f[j].getAttribute("data-early");f[j].textContent=h[k]||"";if(k==="n")f[j].setAttribute("href","/trade/"+h.k)}}`
  + `B[n].querySelector("[data-early-funds-note]").textContent=(F.more?F.more+(F.more===1?" more fund comes":" more funds come")+" with the page. ":"")+(F.away?F.away+(F.away===1?" fund":" funds")+" with less than $0.01 not shown. ":"")+(F.unread?"Some insurance funds could not be read. ":"");B[n].setAttribute("data-painted","")}e=document.querySelectorAll("[data-early-funds-asof]");for(i=0;i<e.length;i++){e[i].removeAttribute("aria-busy");e[i].textContent="Read at "+("0"+t.getHours()).slice(-2)+":"+("0"+t.getMinutes()).slice(-2)+(F.unread?", some missing":"")}return B.length}`
  + `var r=b.list&&b.list.rows?b.list:s;if(r&&r.rows&&/^\\/(markets\\/?)?$/.test(location.pathname)){if(!(Date.now()-(r.seenAt||r.at)<${MAX_TOTAL_AGE_MS}))return 1;e=document.querySelectorAll("[data-early-row]");`
  + `for(i=0;i<e.length;i++){a=e[i];h=(location.pathname==="/"&&r.home||r.rows)[i];if(!h){a.style.display="none";continue}a.setAttribute("href","/trade/"+h.k);a.setAttribute("data-painted","");f=a.querySelectorAll("[data-early]");for(j=0;j<f.length;j++){v=h[f[j].getAttribute("data-early")]||"";f[j].textContent=v;if(v)f[j].setAttribute("data-dir",v.charAt(0)==="-"?"down":"up")}}return e.length}`
  + `var H=b.head&&b.head.head,z=H?b.head:s;m=/^\\/trade(?:\\/([^\\/]+))?\\/?$/.exec(location.pathname);`
  // the bars, with the time they were read: also where the price is too old to write. 0 = the frame is not there yet
  + `var P=b.pic,u=1;if(m&&P&&P.pic&&P.k===(m[1]||(H?H.k:s&&s.first))&&Date.now()-(P.seenAt||P.at)<${BARS_MAX_AGE_MS}){e=document.querySelectorAll("[data-early-bars]");u=e.length;for(i=0;i<u;i++){f=e[i].querySelectorAll("[data-bar]");for(j=0;j<f.length;j++)f[j].setAttribute("d",String(P.pic[f[j].getAttribute("data-bar")]||""));e[i].setAttribute("data-painted","")}`
  + `t=new Date(P.seenAt||P.at);b.asof=(P.kind==="index"?"Index price, read at ":"Pool price from CoinGecko, read at ")+("0"+t.getHours()).slice(-2)+":"+("0"+t.getMinutes()).slice(-2)+". ";e=document.querySelectorAll("[data-early-asof]");for(i=0;i<e.length;i++)e[i].textContent=b.asof}`
  + `if(!m||!z||(!H&&!s.heads)||!(Date.now()-(z.seenAt||z.at)<${MAX_TOTAL_AGE_MS}))return u;`
  + `h=H||s.heads[m[1]||s.first]||(s.more&&s.more[m[1]]);if(!h||typeof h.n!=="string"||typeof h.p!=="string"||(H&&m[1]&&H.k!==m[1]))return u;e=document.querySelectorAll("[data-early]");`
  + `for(i=0;i<e.length;i++){a=e[i];f=a.getAttribute("data-early");if(f==="line"){if(h.pts&&(b.barsIn||Date.now()-b.t0>=${LINE_WAIT_MS})){a.setAttribute("points",h.pts);a.parentNode.setAttribute("data-painted","")}continue}v=f==="p"?h.p||h.o||"":h[f]||"";if(v||f==="n"||f==="p")a.textContent=v;`
  + `if(f==="p"){if(!h.p&&h.o)a.setAttribute("data-old","")}if(f==="c"&&v)a.setAttribute("data-dir",v.charAt(0)==="-"?"down":"up")}`
  // nothing to open there (closes only, setting up, ended, not on offer): the two buttons do not offer it
  + `a=document.querySelectorAll("[data-early-side]");for(i=0;i<a.length;i++)a[i].disabled=!!h.q;b.mark&&b.mark();if(e.length&&!m[1])b.said=H?H.k:s.first;return e.length};`
  // Long and Short answer from the first picture: the choice is kept with the address it was made at, and the page takes it over there (early-paint.ts)
  + `b.mark=function(){var e=document.querySelectorAll("[data-early-side]"),i;for(i=0;i<e.length;i++)e[i].setAttribute("aria-pressed",String(b.sideAt===location.pathname&&e[i].getAttribute("data-early-side")===b.side))};`
  + `document.addEventListener("click",function(ev){var t=ev.target&&ev.target.closest&&ev.target.closest("[data-early-side]");if(!t)return;b.side=t.getAttribute("data-early-side");b.sideAt=location.pathname;b.open=1;b.mark()});`
  // a token pressed in the /create frame is kept, and the page takes it over (early-create.ts)
  + `document.addEventListener("click",function(ev){var t=ev.target&&ev.target.closest&&ev.target.closest("[data-early-pick]"),m=t&&t.getAttribute("data-mint");if(!m)return;b.pick=b.picked=m;var e=document.querySelectorAll("[data-early-pick]"),i;for(i=0;i<e.length;i++)e[i].setAttribute("aria-pressed",String(e[i]===t))});`
  + `b.go=function(){var n=0;(function t(){try{if(!b.paint()&&n++<100)setTimeout(t,30)}catch(e){}})()};b.snap.then(function(j){b.file=j;b.go()});`
  + `if(b.rows)b.rows.then(function(j){b.list=j;b.go()});if(b.head)b.head.then(function(j){b.head=j;b.go()});if(b.bars){b.bars.then(function(j){b.pic=j;b.barsIn=1;b.go()});setTimeout(b.go,${LINE_WAIT_MS})}if(b.funds){b.funds.then(function(j){b.fundsIn=j;b.go()});document.addEventListener("DOMContentLoaded",function(){b.go()})}if(b.trend){b.trend.then(function(j){b.trending=j;b.trendAt=Date.now();b.go()});document.addEventListener("DOMContentLoaded",function(){b.go()})}`;

/** this browser's wallet had open positions the last time (components/lean/shell/held.ts): the room for their bar is there from the first picture */
export const HELD_KEY = "lean-held", HELD_ATTR = "data-held";
const HELD = `try{if(localStorage.getItem(${js(HELD_KEY)}))document.documentElement.setAttribute(${js(HELD_ATTR)},"")}catch(e){}`;

/** set on <html> where this browser remembers no wallet (the wallet library's own key): nothing will connect by itself, and /portfolio's first picture may say so (PortfolioFrame). Privy keeps its own record: never set there */
export const NO_WALLET_ATTR = "data-no-wallet";
const noWallet = (): string => (process.env.NEXT_PUBLIC_PRIVY_APP_ID ? "" : `try{if(!localStorage.getItem("walletName"))document.documentElement.setAttribute(${js(NO_WALLET_ATTR)},"")}catch(e){}`);

/**
 * The inline <head> script: starts both fetches before the JS is parsed (Lean builds only). Plain ES5, no dependencies.
 * Except the market list of a visitor (NO_WALLET_ATTR) on /portfolio and /create: nothing of the first picture comes from it there, and on a slow line it takes a share from the scripts
 * the Connect button waits for. `b.ask` (bootSnap) then asks for it, once, when the app takes it up.
 */
export function bootScript(manifestUrl: string | undefined): string {
  // `c` in the script, for the funds: `no-cache` = the server answers for them in this load. Their age is counted from the answer's own headers, and those of a stored answer are old ones
  const m = manifestUrl ? `,manifest:fetch(${js(manifestUrl)},{cache:"no-store"}).then(function(r){return r.ok?r.json():null}).catch(function(){return null})` : "";
  // a time limit: a request that never ends would hold the page's first reads back for good
  return `${HELD}${noWallet()}try{var g=function(u,c){var o=c?{cache:c}:{};if(window.AbortSignal&&AbortSignal.timeout)o.signal=AbortSignal.timeout(8000);return(o.cache||o.signal?fetch(u,o):fetch(u)).then(function(r){if(!r.ok)return null;var h=r.headers,d=h?Date.parse(h.get("date")):0,a=h?Number(h.get("age")||0):0;return r.json().then(function(j){if(j&&typeof j.at==="number")j.seenAt=Date.now()-Math.max(0,d?d+a*1000-j.at:Date.now()-j.at);return j})}).catch(function(){return null})};`
    + `var t=/^\\/trade(?:\\/([^\\/]+))?\\/?$/.exec(location.pathname),A,u=${js(SNAPSHOT_PATH)}+((/^\\/(${SNAPSHOT_PAGES.join("|")})(\\/|$)/.exec(location.pathname)||[])[1]?"?page="+location.pathname.split("/")[1]:""),b=window.${BOOT}={t0:Date.now(),stats:/^\\/markets\\/?$/.test(location.pathname)?g(${js(STATS_PATH)}):0,bars:t?g(${js(SNAPSHOT_PATH + "?bars=")}+(t[1]||"")):0,trend:/^\\/create\\/?$/.test(location.pathname)?g(${js(QUALIFYING_PATH)}):0,head:t?g(${js(SNAPSHOT_PATH + "?head=")}+(t[1]||"")):0,funds:/^\\/stake\\/?$/.test(location.pathname)?g(${js(SNAPSHOT_PATH + "?funds=1")},"no-cache"):0,rows:/^\\/(markets\\/?)?$/.test(location.pathname)?g(${js(SNAPSHOT_PATH + "?rows=1")}):0,snap:/^\\/(portfolio|create)\\/?$/.test(location.pathname)&&document.documentElement.hasAttribute(${js(NO_WALLET_ATTR)})?new Promise(function(r){A=r}):g(u)${m}};if(A)b.ask=function(){delete b.ask;A(g(u))};${PAINT}}catch(e){}`;
}
