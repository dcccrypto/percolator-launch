/**
 * When each polled read last ran, and when the next one is due. The clock of a read is the read itself, not a timer that restarts: a feed that goes up and down cannot postpone it.
 * One record per SWR key (kept per SWR cache), shared by every hook that reads the same key. No React here (hooks/lean/usePolled.ts binds it).
 *
 * Four rules hold for every read, whatever asked for it:
 *  (a) data without a read time (`okAt`) is not loaded: `accepted` and `wrote` are the only ways to get one, and the page shows nothing without it;
 *  (b) an event of the feed only sets `asked`. That is one flag per key, so it can add one read, after the one in flight has ended, never over it;
 *  (c) the long interval and the long age limit are for a number that `isStretched` says is covered: its read was taken, was complete, and its data is from after the feed started to cover it;
 *  (d) one read per key at a time, and it runs to its own end: a due time, an event or a page change never starts another over it (only the user's own action does). `run` ends a read that does not
 *      come back within READ_MAX_MS, as a failure. So a slow answer is always shown, and every read ends as an answer or as an error. After a failure the next try waits longer each time.
 */
import { DROP_GRACE_MS, FEED_FAILED_GAP_MS, FEED_READ_GAP_MS, TICKET_LATE_MS, gatedMs, readLimitMs } from "./limits";

export interface ReadStamp {
  /** when the newest read started (0 = none yet) */
  startedAt: number;
  inflight: boolean;
  /** the newest read that finished failed */
  failed: boolean;
  /** how many reads failed since the last good one */
  fails?: number;
  /** start and end of the read that produced the data on screen; null = no data yet. The end is never the age of the data: an answer can be as old as the start, or older (`dataAgeMs`) */
  okAt: number | null; okDoneAt: number | null;
  /** the data on screen came from a read of which a part failed */
  partial?: boolean;
  /** the feed asked for a read that has not started yet */
  asked?: boolean;
  /** when the newest finished read ended; when the last read the feed had asked for started or ended */
  endedAt?: number; fedAt?: number;
  /** when the feed last covered the number on screen (isStretched) */
  coveredTo?: number;
}
/**
 * A read that has not come back after this long is ended as failed (a request that hangs for ever). Longer than any read that still works: one call may take 45 s of waiting for a busy RPC
 * (lib/engine/rpc.ts: 8 retries) and the longest read makes 5 calls one after the other. Any shorter bound throws away answers and starts again, for ever when the RPC is slow for everybody.
 * The page does not wait for it to say so: an old number has its limit, and an empty place is reported after TICKET_LATE_MS (usePolled `waiting`).
 */
export const READ_MAX_MS = 300_000;
/** the longest wait between a failed read and the next one */
export const FAILED_GAP_MS = 60_000;
/** the wait after the n-th failure in a row: 10, 20, 40, 60, 60 .. s, counted from the END of the read. The one retry rule: the due reads and the reads the feed asks for both obey it */
export const failedGapMs = (fails: number): number => Math.min(FAILED_GAP_MS, FEED_FAILED_GAP_MS * 2 ** Math.max(0, fails - 1));
const rested = (s: ReadStamp, now: number): boolean => Math.abs(now - (s.endedAt ?? s.startedAt)) >= failedGapMs(s.fails ?? 1);
/** how often due reads are looked for; a read may run up to half of this early, so that an interval is never stretched by a whole tick */
export const DUE_TICK_MS = 1_000;

export interface FeedState { /** the feed has covered this read without a gap since then; null = it does not */ quietSince: number | null; /** when the last long live period ended (0 = never) */ droppedAt: number }
const taken = (s: ReadStamp): boolean => s.okAt !== null && s.okAt >= s.startedAt;
/** the feed stands in for reads of the number on screen: rule (c). `dataAgeMs`: how old the data of a read may be when the read starts */
export const isStretched = (s: ReadStamp, feed: FeedState, dataAgeMs = 0): boolean => feed.quietSince !== null && s.okAt !== null && s.okAt - dataAgeMs >= feed.quietSince && !s.partial;
/** how old the number on screen may be before the page says so; `slowMs` = 0 when its read may not be stretched here */
export function limitOf(s: ReadStamp, now: number, oldMs: number, slowMs: number, feed: FeedState, ticket: boolean, dataAgeMs = 0): number {
  if (ticket) return oldMs + TICKET_LATE_MS;
  const justDropped = !s.partial && s.okAt !== null && s.okAt < feed.droppedAt && now - feed.droppedAt < DROP_GRACE_MS;
  return readLimitMs(oldMs, isStretched(s, feed, dataAgeMs) || justDropped ? slowMs : 0);
}

/** the read the feed asked for may start now: never while one is in flight (`end` and the page's every-second look come back to it) */
export const isAskDue = (s: ReadStamp, now: number): boolean =>
  !!s.asked && !s.inflight && s.startedAt > 0 && Math.abs(now - (s.fedAt ?? 0)) >= FEED_READ_GAP_MS && (!s.failed || rested(s, now));

/** `heldAt`: since when the page holds the number back as too old for a ticket (null = it does not) */
export function isDue(s: ReadStamp, now: number, oldMs: number, slowMs: number, feed: FeedState, heldAt: number | null = null, dataAgeMs = 0): boolean {
  if (s.startedAt === 0) return false; // SWR makes the first read itself
  if (s.inflight) return false; // rule (d)
  const age = now - s.startedAt;
  if (age < 0) return true; // the clock was set back
  if (heldAt !== null && s.startedAt < heldAt) return true; // somebody waits for this number: one read now, also in the gap after a failure
  if (s.failed) return rested(s, now);
  if (!taken(s) && age >= DUE_TICK_MS) return true; // the answer was thrown away (another wallet was on screen, or the data was written meanwhile)
  if (s.startedAt < feed.droppedAt && age >= DUE_TICK_MS) return true; // what was on screen leaned on a feed that is gone: read now
  return age >= gatedMs(oldMs, taken(s) && isStretched(s, feed, dataAgeMs), slowMs) - DUE_TICK_MS / 2;
}

type Listener = () => void;
export class ReadBook {
  private readonly m = new Map<string, ReadStamp>();
  private readonly waiting = new Map<string, Listener[]>();
  private readonly listeners = new Set<Listener>();
  get(id: string): ReadStamp { let s = this.m.get(id); if (!s) { s = { startedAt: 0, inflight: false, failed: false, okAt: null, okDoneAt: null }; this.m.set(id, s); } return s; }
  private readonly part = new Map<string, boolean>();
  /** run a read and keep its times; an older read that ends after a newer one started changes nothing. `partial`: a part of this answer could not be read */
  async run<T>(id: string, fn: () => Promise<T> | T, partial?: (v: T) => boolean): Promise<T> {
    const s = this.get(id), at = Date.now(); let mine = true;
    this.newest.set(id, () => { mine = false; }); // replaced by the next read
    s.startedAt = at; s.inflight = true;
    const fed = !!s.asked; s.asked = false; // whatever the feed asked for before this moment, this read answers
    if (fed) s.fedAt = at;
    const end = (failed: boolean) => { if (!mine) return; s.inflight = false; s.failed = failed; s.fails = failed ? (s.fails ?? 0) + 1 : 0; s.endedAt = Date.now(); if (fed) s.fedAt = s.endedAt; const w = this.waiting.get(id); if (w) { this.waiting.delete(id); setTimeout(() => w.forEach((f) => f()), 0); } }; // after SWR stored the answer
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, no) => { timer = setTimeout(() => no(new Error("The network did not answer in time. This page keeps trying.")), READ_MAX_MS); });
    try { const v = await Promise.race([fn(), tooLong]); if (mine) this.part.set(id, !!partial?.(v)); end(false); return v; } catch (e) { end(true); throw e; } finally { clearTimeout(timer); }
  }
  private readonly newest = { map: new Map<string, () => void>(), set(id: string, drop: () => void) { this.map.get(id)?.(); this.map.set(id, drop); } };
  /** SWR took the answer of the newest read: it is what the page shows from now on */
  accepted(id: string): void { const s = this.get(id); s.okAt = s.startedAt; s.okDoneAt = Date.now(); s.partial = this.part.get(id) ?? false; this.tell(); }
  /** the page wrote a value into the data. `at`: it was read from the chain then; without it the data keeps its age (a row was added). A read in flight is thrown away by SWR, so another is asked for */
  wrote(id: string, at?: number): void { const s = this.get(id); if (s.inflight) s.asked = true; if (at !== undefined) { s.okAt = s.okDoneAt = at; s.partial = false; } this.tell(); }
  /** the feed asks for a read (rule b); true = nothing was waiting yet */
  ask(id: string): boolean { const s = this.get(id), first = !s.asked; s.asked = true; return first; }
  /** the user did something that needs this number (opened a ticket on it, pressed refresh): the waits after failures start again from the shortest */
  fresh(id: string): void { this.get(id).fails = 0; }
  private tell(): void { for (const l of [...this.listeners]) l(); }
  /** now, or once the read in flight has been stored: writing into the list during a read would make SWR throw that read away */
  whenSettled(id: string, fn: Listener): void { const s = this.get(id); if (!s.inflight) fn(); else this.waiting.set(id, [...(this.waiting.get(id) ?? []), fn]); }
  subscribe = (l: Listener): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
}
const books = new WeakMap<object, ReadBook>();
export const bookOf = (cache: object): ReadBook => { let b = books.get(cache); if (!b) { b = new ReadBook(); books.set(cache, b); } return b; };
