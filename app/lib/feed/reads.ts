/**
 * When each polled read last ran, and when the next one is due. The clock of a read is the read itself, not a timer that restarts: a feed that goes up and down cannot postpone it.
 * One record per SWR key (kept per SWR cache), shared by every hook that reads the same key. No React here (hooks/lean/usePolled.ts binds it).
 */
import { gatedMs } from "./limits";

export interface ReadStamp {
  /** when the newest read started (0 = none yet) */
  startedAt: number;
  inflight: boolean;
  /** the newest read that finished failed */
  failed: boolean;
  /** start and end of the read that produced the data on screen; null = no data yet */
  okAt: number | null; okDoneAt: number | null;
}
/** a read that has not come back after this long no longer holds back the next one */
export const STUCK_MS = 30_000;
/** after a failure the read's own retries run (at most 60 s apart, lib/engine/poll.ts); once they are used up it is tried again this long after the last try */
export const FAILED_GAP_MS = 65_000;
/** how often due reads are looked for; a read may run up to half of this early, so that an interval is never stretched by a whole tick */
export const DUE_TICK_MS = 1_000;

export interface FeedState { /** the feed has covered this read without a gap since then; null = it does not */ quietSince: number | null; /** when the last long live period ended (0 = never) */ droppedAt: number }

export function isDue(s: ReadStamp, now: number, oldMs: number, slowMs: number, feed: FeedState): boolean {
  if (s.startedAt === 0) return false; // SWR makes the first read itself
  const age = now - s.startedAt;
  if (age < 0) return true; // the clock was set back
  if (s.inflight && age < STUCK_MS) return false;
  if (s.failed && !s.inflight) return age >= Math.max(FAILED_GAP_MS, oldMs);
  if (s.startedAt < feed.droppedAt && age >= DUE_TICK_MS) return true; // what was on screen leaned on a feed that is gone: read now
  // "nothing changed since" is only known for a read that began after the feed started to cover it
  const slow = feed.quietSince !== null && s.startedAt >= feed.quietSince;
  return age >= gatedMs(oldMs, slow, slowMs) - DUE_TICK_MS / 2;
}

type Listener = () => void;
export class ReadBook {
  private readonly m = new Map<string, ReadStamp>();
  private readonly waiting = new Map<string, Listener[]>();
  private readonly listeners = new Set<Listener>();
  get(id: string): ReadStamp { let s = this.m.get(id); if (!s) { s = { startedAt: 0, inflight: false, failed: false, okAt: null, okDoneAt: null }; this.m.set(id, s); } return s; }
  /** run a read and keep its times; an older read that ends after a newer one started changes nothing */
  async run<T>(id: string, fn: () => Promise<T> | T): Promise<T> {
    const s = this.get(id), at = Date.now(); let mine = true;
    this.newest.set(id, () => { mine = false; }); // replaced by the next read
    s.startedAt = at; s.inflight = true;
    const end = (failed: boolean) => { if (!mine) return; s.inflight = false; s.failed = failed; const w = this.waiting.get(id); if (w) { this.waiting.delete(id); setTimeout(() => w.forEach((f) => f()), 0); } }; // after SWR stored the answer
    try { const v = await fn(); end(false); return v; } catch (e) { end(true); throw e; }
  }
  private readonly newest = { map: new Map<string, () => void>(), set(id: string, drop: () => void) { this.map.get(id)?.(); this.map.set(id, drop); } };
  /** SWR took the answer of the newest read: it is what the page shows from now on */
  accepted(id: string): void { const s = this.get(id); s.okAt = s.startedAt; s.okDoneAt = Date.now(); for (const l of [...this.listeners]) l(); }
  /** now, or once the read in flight has been stored: writing into the list during a read would make SWR throw that read away */
  whenSettled(id: string, fn: Listener): void { const s = this.get(id); if (!s.inflight || Date.now() - s.startedAt > STUCK_MS) fn(); else this.waiting.set(id, [...(this.waiting.get(id) ?? []), fn]); }
  subscribe = (l: Listener): (() => void) => { this.listeners.add(l); return () => { this.listeners.delete(l); }; };
}
const books = new WeakMap<object, ReadBook>();
export const bookOf = (cache: object): ReadBook => { let b = books.get(cache); if (!b) { b = new ReadBook(); books.set(cache, b); } return b; };
