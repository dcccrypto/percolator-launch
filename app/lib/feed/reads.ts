/**
 * When each polled read last ran, and when the next one is due. The clock of a read is the read itself, not a timer that restarts: a feed that goes up and down cannot postpone it.
 * One record per SWR key (kept per SWR cache), shared by every hook that reads the same key. No React here (hooks/lean/usePolled.ts binds it).
 *
 * Three rules hold for every read, whatever asked for it:
 *  (a) data without a read time (`okAt`) is not loaded: `accepted` and `wrote` are the only ways to get one, and the page shows nothing without it;
 *  (b) an event of the feed only sets `asked`. That is one flag per key, so it can add one read, after the one in flight has ended, never over it;
 *  (c) the long interval and the long age limit are for a number that `isStretched` says is covered: its read was taken, was complete, and began after the feed started to cover it.
 */
import { DROP_GRACE_MS, FEED_FAILED_GAP_MS, FEED_READ_GAP_MS, TICKET_LATE_MS, gatedMs, readLimitMs } from "./limits";

export interface ReadStamp {
  /** when the newest read started (0 = none yet) */
  startedAt: number;
  inflight: boolean;
  /** the newest read that finished failed */
  failed: boolean;
  /** start and end of the read that produced the data on screen; null = no data yet */
  okAt: number | null; okDoneAt: number | null;
  /** the data on screen came from a read of which a part failed */
  partial?: boolean;
  /** the feed asked for a read that has not started yet */
  asked?: boolean;
  /** when the newest finished read ended; when the last read the feed had asked for started or ended */
  endedAt?: number; fedAt?: number;
}
/** a read that has not come back after this long no longer holds back the next one */
export const STUCK_MS = 30_000;
/** after a failure the read's own retries run (at most 60 s apart, lib/engine/poll.ts); once they are used up it is tried again this long after the last try */
export const FAILED_GAP_MS = 65_000;
/** how often due reads are looked for; a read may run up to half of this early, so that an interval is never stretched by a whole tick */
export const DUE_TICK_MS = 1_000;

export interface FeedState { /** the feed has covered this read without a gap since then; null = it does not */ quietSince: number | null; /** when the last long live period ended (0 = never) */ droppedAt: number }
const taken = (s: ReadStamp): boolean => s.okAt !== null && s.okAt >= s.startedAt;
/** the feed stands in for reads of the number on screen: rule (c) */
export const isStretched = (s: ReadStamp, feed: FeedState): boolean => feed.quietSince !== null && s.okAt !== null && s.okAt >= feed.quietSince && !s.partial;
/** how old the number on screen may be before the page says so; `slowMs` = 0 when its read may not be stretched here */
export function limitOf(s: ReadStamp, now: number, oldMs: number, slowMs: number, feed: FeedState, ticket: boolean): number {
  if (ticket) return oldMs + TICKET_LATE_MS;
  const justDropped = !s.partial && s.okAt !== null && s.okAt < feed.droppedAt && now - feed.droppedAt < DROP_GRACE_MS;
  return readLimitMs(oldMs, isStretched(s, feed) || justDropped ? slowMs : 0);
}

/** the read the feed asked for may start now: never while one is in flight (`end` and the page's every-second look come back to it) */
export const isAskDue = (s: ReadStamp, now: number): boolean =>
  !!s.asked && !s.inflight && s.startedAt > 0 && Math.abs(now - (s.fedAt ?? 0)) >= FEED_READ_GAP_MS && (!s.failed || Math.abs(now - (s.endedAt ?? 0)) >= FEED_FAILED_GAP_MS);

/** `heldAt`: since when the page holds the number back as too old for a ticket (null = it does not) */
export function isDue(s: ReadStamp, now: number, oldMs: number, slowMs: number, feed: FeedState, heldAt: number | null = null): boolean {
  if (s.startedAt === 0) return false; // SWR makes the first read itself
  const age = now - s.startedAt;
  if (age < 0) return true; // the clock was set back
  if (s.inflight && age < STUCK_MS) return false;
  if (heldAt !== null && !s.inflight && s.startedAt < heldAt) return true; // somebody waits for this number: one read now, also in the gap after a failure
  if (s.failed && !s.inflight) return age >= Math.max(FAILED_GAP_MS, oldMs);
  if (!s.inflight && !taken(s) && age >= DUE_TICK_MS) return true; // the answer was thrown away (another wallet was on screen, or the data was written meanwhile)
  if (s.startedAt < feed.droppedAt && age >= DUE_TICK_MS) return true; // what was on screen leaned on a feed that is gone: read now
  return age >= gatedMs(oldMs, taken(s) && isStretched(s, feed), slowMs) - DUE_TICK_MS / 2;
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
    const end = (failed: boolean) => { if (!mine) return; s.inflight = false; s.failed = failed; s.endedAt = Date.now(); if (fed) s.fedAt = s.endedAt; const w = this.waiting.get(id); if (w) { this.waiting.delete(id); setTimeout(() => w.forEach((f) => f()), 0); } }; // after SWR stored the answer
    try { const v = await fn(); if (mine) this.part.set(id, !!partial?.(v)); end(false); return v; } catch (e) { end(true); throw e; }
  }
  private readonly newest = { map: new Map<string, () => void>(), set(id: string, drop: () => void) { this.map.get(id)?.(); this.map.set(id, drop); } };
  /** SWR took the answer of the newest read: it is what the page shows from now on */
  accepted(id: string): void { const s = this.get(id); s.okAt = s.startedAt; s.okDoneAt = Date.now(); s.partial = this.part.get(id) ?? false; this.tell(); }
  /** the page wrote a value into the data. `at`: it was read from the chain then; without it the data keeps its age (a row was added). A read in flight is thrown away by SWR, so another is asked for */
  wrote(id: string, at?: number): void { const s = this.get(id); if (s.inflight) s.asked = true; if (at !== undefined) { s.okAt = s.okDoneAt = at; s.partial = false; } this.tell(); }
  /** the feed asks for a read (rule b); true = nothing was waiting yet */
  ask(id: string): boolean { const s = this.get(id), first = !s.asked; s.asked = true; return first; }
  private tell(): void { for (const l of [...this.listeners]) l(); }
  /** now, or once the read in flight has been stored: writing into the list during a read would make SWR throw that read away */
  whenSettled(id: string, fn: Listener): void { const s = this.get(id); if (!s.inflight || Date.now() - s.startedAt > STUCK_MS) fn(); else this.waiting.set(id, [...(this.waiting.get(id) ?? []), fn]); }
  subscribe = (l: Listener): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
}
const books = new WeakMap<object, ReadBook>();
export const bookOf = (cache: object): ReadBook => { let b = books.get(cache); if (!b) { b = new ReadBook(); books.set(cache, b); } return b; };
