/**
 * Room at the price servers. They follow a fixed number of tokens, and all of those together may need only so many accounts a look: a feed over either limit is never pushed, and
 * whoever has a place keeps it before a newcomer. So the app has to know before anybody pays for a new feed.
 * Each server says it in a small file of its own (keeper#610, PFP_PUBLIC_FILE). Where a deployment names their addresses, two of the three decide, as they do for a price; without them, or with
 * fewer than two that are fresh, the registrar counts for itself on chain (registrar.ts awakeFeeds) against the limits in rules.ts.
 */
import type { DexCode, FeedEvent } from "./user-policy";

/** three addresses with commas, server side only */
export const PLACES_ENV = "LEAN_PLACES_URLS";
/** a file older than this is from a server that is down */
export const PLACES_OLD_MS = 60_000;
export const PLACES_LOOK_MS = 5_000;
const NEEDED = 2, WAIT_MS = 2_000, MOST_BYTES = 200_000;

/** accounts one look at a pool of this kind needs: the pool, and its two vaults where the price is in them. md has no price that is read */
export const POOL_ACCOUNTS: Record<DexCode, number> = { ps: 3, r4: 3, rc: 3, wp: 1, rl: 1, m2: 1, md: 0 };
/** the most a token can need: three pools of the dearest kind. A place is only given while this fits */
export const TOKEN_ACCOUNTS = 9;
export const accountsOfFeed = (e: Pick<FeedEvent, "p"> | undefined): number => (e ? e.p.reduce((n, [dex]) => n + (POOL_ACCOUNTS[dex] ?? 3), 0) : TOKEN_ACCOUNTS);

export interface Places { room: boolean; max: number; accounts: number; /** awake, but over the limit: no price comes for it */ waiting: ReadonlySet<string> }

const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
/** one server's file; null = not one, or an old one */
export function parsePlaces(j: unknown, now: number): Places | null {
  const o = j as { v?: unknown; at?: unknown; tokens?: { room?: unknown; max?: unknown; accounts?: { max?: unknown }; waiting?: unknown } } | null, t = o?.tokens;
  if (o?.v !== 1 || !count(o.at) || Math.abs(now - o.at * 1000) > PLACES_OLD_MS) return null;
  if (!t || typeof t.room !== "boolean" || !count(t.max) || !count(t.accounts?.max) || !Array.isArray(t.waiting)) return null;
  return { room: t.room, max: t.max, accounts: t.accounts.max, waiting: new Set(t.waiting.filter((f): f is string => typeof f === "string")) };
}
/** what two of the servers say; null = fewer than two said anything */
export function agreedPlaces(said: readonly (Places | null)[]): Places | null {
  const all = said.filter((x): x is Places => !!x), waits = new Map<string, number>();
  if (all.length < NEEDED) return null;
  for (const f of all.flatMap((x) => [...x.waiting])) waits.set(f, (waits.get(f) ?? 0) + 1);
  return { room: all.filter((x) => x.room).length >= NEEDED, max: Math.min(...all.map((x) => x.max)), accounts: Math.min(...all.map((x) => x.accounts)), waiting: new Set([...waits].filter(([, n]) => n >= NEEDED).map(([f]) => f)) };
}

let kept: { at: number; what: Promise<Places | null> } | null = null;
export const resetPlaces = (): void => { kept = null; };
/** the servers' own word, looked up at most every few seconds. It never fails: null = count yourself */
export function placesNow(env: NodeJS.ProcessEnv = process.env, f: typeof fetch = fetch, now: () => number = Date.now): Promise<Places | null> {
  const urls = [...new Set((env[PLACES_ENV] ?? "").split(",").map((x) => x.trim()).filter(Boolean))].slice(0, 3);
  if (urls.length < NEEDED) return Promise.resolve(null);
  if (kept && now() - kept.at < PLACES_LOOK_MS) return kept.what;
  const what = Promise.all(urls.map(async (u) => {
    try {
      const r = await f(u, { signal: AbortSignal.timeout(WAIT_MS), cache: "no-store" }), text = r.ok ? await r.text() : "";
      return text && text.length <= MOST_BYTES ? parsePlaces(JSON.parse(text), now()) : null;
    } catch { return null; }
  })).then(agreedPlaces);
  kept = { at: now(), what };
  return what;
}
