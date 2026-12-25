/**
 * How old a number may be before it is no longer shown as current, and how often a chain read still runs while the push feed is live.
 * One place, so the pages, the polling gates and the tests all use the same limits.
 *
 * The feed is the SIGNAL that nothing changed (or what changed); the chain stays the source of what is signed. A read the user signs on, an order limit and a
 * withdrawable amount are read from the chain at press time and never from this folder (__tests__/feed/fence.test.ts fails if a send or limit module imports it).
 */
/** the indexer sends a beat every 5 s: the feed is live while it said anything (beat, mark, trade, hello) within this long (two beats and a little more) */
export const FEED_HEARD_MS = 12_000;
/** the indexer's own last chain pass may be this old before the feed is not trusted for "nothing changed" (its websocket carries the changes; the pass is the safety net) */
export const FEED_PASS_MS = 15 * 60_000;
/** while the feed is live a chain read of the lists runs this often (a safety read, not the source of what is on screen); without the feed the old interval applies */
export const SAFETY_READ_MS = 300_000;
/** a number read from the chain is shown as current for at most this long; after it the page says how old it is */
export const CHAIN_READ_LIMIT_MS = SAFETY_READ_MS + 60_000;
/** a pushed mark is shown while the feed is live; a mark pushed before the feed went quiet is shown no longer than this after it went quiet */
export const MARK_GRACE_MS = 0;
/** after one of the user's own events arrives, the chain is read again at once, and no more often than this */
export const OWN_EVENT_MIN_GAP_MS = 400;

/** polling interval of a read that the feed also covers: the safety interval while the feed is live, the old interval otherwise */
export const gatedMs = (oldMs: number, live: boolean, safetyMs = SAFETY_READ_MS): number => (live ? Math.max(oldMs, safetyMs) : oldMs);
/** age of a value read at `at` (ms since epoch) that was `ageAtReadMs` old when read */
export const ageOf = (at: number, now: number, ageAtReadMs = 0): number => Math.max(0, now - at) + Math.max(0, ageAtReadMs);
/** true when a number of this age may still be shown as current */
export const isCurrent = (ageMs: number | null | undefined, limitMs: number): boolean => typeof ageMs === "number" && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= limitMs;
