/**
 * How old a number may be before it is no longer shown as current, and how often a chain read still runs while the push feed is live.
 * One place, so the pages, the polling gates and the tests all use the same limits.
 *
 * The feed is the SIGNAL that nothing changed (or what changed); the chain stays the source of what is signed. A read the user signs on, an order limit and a
 * withdrawable amount never come from this folder (__tests__/feed/fence.test.ts fails if a send or limit module imports it), and the reads they come from keep their own interval (surfaces.ts).
 */
/** the indexer sends a beat every 5 s: the feed is live while its last beat is at most this old (two beats and a little more); marks and rows alone prove nothing about the indexer's own state */
export const FEED_HEARD_MS = 12_000;
/** the indexer's own last chain pass may be this old before the feed is not trusted for "nothing changed" (its websocket carries the changes; the pass is the safety net) */
export const FEED_PASS_MS = 15 * 60_000;
/** while the feed is live a chain read of the lists runs this often (a safety read, not the source of what is on screen); without the feed the old interval applies */
export const SAFETY_READ_MS = 300_000;
/** a number read from the chain is shown as current for at most this long; after it the page says how old it is */
export const CHAIN_READ_LIMIT_MS = SAFETY_READ_MS + 60_000;
/** the same for a read that keeps its own (short) interval: a few missed reads, not six minutes */
export const FAST_READ_LIMIT_MS = 120_000;
/** a number an order or withdrawal is sized from: this much over its own interval (a slow read and two retries), then the page says how old it is */
export const TICKET_LATE_MS = 30_000;
/** the limit of a read with this interval; `slowMs` = the stretched interval it may use now (0 = it may not) */
export const readLimitMs = (oldMs: number, slowMs: number): number => (slowMs > oldMs ? slowMs + 60_000 : Math.max(FAST_READ_LIMIT_MS, oldMs + 60_000));
/** the feed must have been live without a break for this long before any read is stretched, so a feed that goes up and down stretches nothing */
export const SLOW_AFTER_MS = 8_000;
/** the live server sends the rows of at most this many traders and this many markets to one page (lib/live/protocol.ts FEED_MAX_FILTER; a test keeps them equal) */
export const FEED_MAX_WANTS = 8;
/** a trader or market asked for this long ago is certainly in the live server's filter */
export const WANT_SETTLE_MS = 2_000;
/** after one of the user's own events the chain is read at once and again after these: the RPC can be a moment behind the indexer */
export const OWN_EVENT_AGAIN_MS = [2_000, 6_000] as const;
/** a pushed mark of a market the wallet holds reads the account again, no more often than this */
export const HELD_MARK_GAP_MS = 5_000;
/** after one of the user's own events arrives, the chain is read again at once, and no more often than this */
export const OWN_EVENT_MIN_GAP_MS = 400;
/** whatever the feed says and however often: at least this long between the end of one read it asked for and the start of the next (per read, lib/feed/reads.ts) */
export const FEED_READ_GAP_MS = 2_000;
/** after a read that failed it is made again this long after that failure, twice as long after each further one, up to FAILED_GAP_MS (lib/feed/reads.ts). A busy RPC is not asked more often because the feed is busy too */
export const FEED_FAILED_GAP_MS = 10_000;
/** a list read slowly before a ticket opened is still used when it is at most this much over the old interval: the time a normal read takes, which the old interval had on top as well */
export const HOLD_SLACK_MS = 5_000;
/**
 * An answer can show the chain as it was this long before the read started: two hooks share one answer for 2 s, and the RPC can be behind the indexer that pushed (the last of OWN_EVENT_AGAIN_MS
 * rests on the same figure). It decides what the feed is trusted for (overlay, coverage); it is not added to the age the page reports.
 */
export const READ_LAG_MS = 6_000;
/** the chart draws the chain's mark into its last candle only if the read of the list started at most this long ago: the list's 30 s and what a ticket allows on top */
export const CHART_MARK_MS = 30_000 + TICKET_LATE_MS;
/** a read that leaned on a live feed gets this long after the feed went away for the read that replaces it, before the page calls it old */
export const DROP_GRACE_MS = 20_000;

/** polling interval of a read that the feed also covers: the safety interval while the feed is live, the old interval otherwise */
export const gatedMs = (oldMs: number, live: boolean, safetyMs = SAFETY_READ_MS): number => (live ? Math.max(oldMs, safetyMs) : oldMs);
/** age of a value read at `at` (ms since epoch) that was `ageAtReadMs` old when read */
export const ageOf = (at: number, now: number, ageAtReadMs = 0): number => Math.max(0, now - at) + Math.max(0, ageAtReadMs);
/** the longest of several overdue ages; null = none is overdue */
export const oldest = (...ages: (number | null | undefined)[]): number | null => { const a = ages.filter((x): x is number => typeof x === "number"); return a.length ? Math.max(...a) : null; };
/** true when a number of this age may still be shown as current */
export const isCurrent = (ageMs: number | null | undefined, limitMs: number): boolean => typeof ageMs === "number" && Number.isFinite(ageMs) && ageMs >= 0 && ageMs <= limitMs;
