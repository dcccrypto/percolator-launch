"use client";

/**
 * One polled chain or indexer read (SWR) whose interval may be stretched while the push feed covers it. The rules (a) to (d) are in lib/feed/reads.ts.
 * - The next read is due by the age of the last one, looked at every second, so a feed that flaps cannot postpone it.
 * - `ticket`: an amount on this page is sized, priced or limited by this read. It then keeps `oldMs` whatever the feed says, and a value left over from a page that read it slowly is held back
 *   (as "not loaded yet") until a new read is in, so no order is ever sized from a number older than the old interval allowed.
 * - A value whose read time is not known is "not loaded yet" on every page.
 * - The feed covers a value only from the moment this hook began to show its key: what was pushed while another wallet or list was on screen was not heard here.
 * - Never polls a hidden or offline page, like SWR; SWR itself still reads on mount and on focus (never over a read in flight). Tries after a failure are due reads too (reads.ts), not SWR's.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig, type SWRConfiguration, type SWRResponse } from "swr";
import { HOLD_SLACK_MS, READ_LAG_MS, SAFETY_READ_MS, TICKET_LATE_MS } from "@/lib/feed/limits";
import { feedDroppedAt, feedQuietSince, feedResetAt } from "@/lib/feed/store";
import { DUE_TICK_MS, bookOf, isAskDue, isDue, isStretched, limitOf, type FeedState, type ReadBook } from "@/lib/feed/reads";

export interface PollOpts<T = unknown> {
  oldMs: number;
  slowMs?: number;
  /** the feed may stand in for reads here (default false: always `oldMs`) */
  maySlow?: boolean;
  /** see above (default true: the safe answer) */
  ticket?: boolean;
  /** since when the feed covers this read; default: the feed as a whole */
  quietSince?: () => number | null;
  /** a part of this answer could not be read: it is never stretched */
  partial?: (v: T) => boolean;
  /** how old the data can be when a read STARTS, because it comes from a file the server made earlier (a visitor's reads, lib/engine/snapshot.ts; nobody can sign there); default 0 */
  dataAgeMs?: number;
}
export interface Polled<T> extends Pick<SWRResponse<T>, "data" | "error"> {
  /** the USER's own action or refresh: read now, also over a read in flight (that one may be older than the action). Never call it for an event of the feed: that is `kick` */
  mutate: () => Promise<unknown>;
  /** an event of the feed: read now, or once the read in flight has ended; at most one read waits, and never less than FEED_READ_GAP_MS after the last one it asked for */
  kick: () => void;
  /** show this value, just read from the chain by the caller */
  put: (v: T) => void;
  /** change the data on screen (a pushed row); it keeps its age. Call it inside `settled` */
  amend: (fn: (cur: T | undefined) => T | undefined) => void;
  /** run `fn` when no read is in flight */
  settled: (fn: () => void) => void;
  /** age of the data on screen when it is over its limit, else null */
  overdue: (now: number) => number | null;
  /** nothing is on screen (no number yet, or one held back) for longer than TICKET_LATE_MS: for how long, else null */
  waiting: (now: number) => number | null;
  /** the data on screen is at least as new as this: when its read started, less `dataAgeMs`; null = no data yet. Never when the read ended: what moved while it ran may be missing */
  readAt: () => number | null;
}
/** the same key on screen twice (a panel and a sheet) is due for both in the same tick: one of them asks. `swrMutate` does not share a read by itself */
const askedAt = new WeakMap<ReadBook, Map<string, number>>();
const ASK_ONCE_MS = 100;
function claim(book: ReadBook, id: string, t: number): boolean {
  let m = askedAt.get(book);
  if (!m) askedAt.set(book, (m = new Map()));
  const had = m.get(id);
  if (had !== undefined && t - had >= 0 && t - had < ASK_ONCE_MS) return false;
  m.set(id, t); return true;
}
const active = (): boolean => (typeof document === "undefined" || document.visibilityState !== "hidden") && (typeof navigator === "undefined" || navigator.onLine !== false);

/** `id`: a string of its own per key (null with a null key) */
export function usePolled<T>(key: unknown, id: string | null, fetcher: () => Promise<T> | T, swrOpts: SWRConfiguration, poll: PollOpts<T>): Polled<T> {
  const { cache } = useSWRConfig();
  const book: ReadBook = bookOf(cache as object);
  const ticket = poll.ticket ?? true, slowMs = !ticket && poll.maySlow ? poll.slowMs ?? SAFETY_READ_MS : 0;
  const fileMs = poll.dataAgeMs ?? 0;
  const swr = useSWR<T>(id === null ? null : (key as string), () => book.run(id!, fetcher, poll.partial), {
    ...swrOpts, refreshInterval: 0, shouldRetryOnError: false, onSuccess: () => { if (id !== null) book.accepted(id); },
  });
  const { mutate: swrMutate } = swr;
  /** the key on screen now: SWR's mutate acts on that one, whichever render it came from */
  const shown = useRef(id); shown.current = id;
  const mounted = useRef(true); useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []); // a read queued by whenSettled must not start after the hook is gone

  // a ticket opens on a value that was read slowly: hold it back until the next read is in
  const held = useRef<{ id: string | null; ticket: boolean; okAt: number | null; at: number }>({ id: null, ticket: false, okAt: null, at: 0 });
  if (held.current.id !== id || held.current.ticket !== ticket) {
    const okAt = id === null ? null : book.get(id).okAt, at = Date.now();
    held.current = { id, ticket, okAt: ticket && okAt !== null && at - okAt > poll.oldMs + HOLD_SLACK_MS ? okAt : null, at };
  }
  const isHeld = (): boolean => id !== null && held.current.okAt !== null && book.get(id).okAt === held.current.okAt;
  const withheld = useSyncExternalStore(book.subscribe, () => id !== null && (book.get(id).okAt === null || isHeld()), () => false);

  /** since when this hook shows this key, and since when without a break there is nothing to show for it */
  const from = useRef<{ id: string | null; at: number; blankAt: number | null }>({ id: null, at: 0, blankAt: null });
  if (from.current.id !== id) from.current = { id, at: Date.now(), blankAt: null };
  from.current.blankAt = id !== null && withheld ? from.current.blankAt ?? Date.now() : null;

  const now = useRef(poll); now.current = poll;
  const quiet = (): number | null => { const q = slowMs ? (now.current.quietSince ?? feedQuietSince)() : null; return q === null ? null : Math.max(q, from.current.at, feedResetAt()); };
  const feed = (): FeedState => ({ quietSince: quiet(), droppedAt: feedDroppedAt() });
  const look = useRef<() => void>(() => {});
  look.current = () => {
    if (!mounted.current || id === null || shown.current !== id || !active()) return;
    const s = book.get(id), t = Date.now(), heldAt = isHeld() ? held.current.at : null;
    if (slowMs && isStretched(s, feed(), fileMs + READ_LAG_MS)) s.coveredTo = t; // looked at every second: the grace of limitOf is only for a number the feed really covered
    if (heldAt !== null && s.startedAt < heldAt && !s.inflight) book.fresh(id);
    if ((isAskDue(s, t) || isDue(s, t, now.current.oldMs, slowMs && slowMs - fileMs, feed(), heldAt, fileMs + READ_LAG_MS)) && claim(book, id, t)) void swrMutate();
  };
  useEffect(() => { if (id === null) return; const go = () => look.current(); go(); const t = setInterval(go, DUE_TICK_MS); return () => clearInterval(t); }, [id, ticket, slowMs]);

  const kick = useCallback(() => {
    if (id === null) return;
    const first = book.ask(id); // kept with the key: if another key is on screen by then, whoever shows this one next reads it
    if (!book.get(id).inflight) { if (shown.current === id) look.current(); } else if (first) book.whenSettled(id, () => { if (shown.current === id) look.current(); });
  }, [book, id]);
  const mutate = useCallback(() => { if (id !== null) book.fresh(id); return swrMutate(); }, [book, id, swrMutate]);
  const put = useCallback((v: T) => { if (id === null || shown.current !== id) return; void swrMutate(v, { revalidate: false }); book.wrote(id, Date.now()); }, [book, id, swrMutate]);
  const amend = useCallback((fn: (cur: T | undefined) => T | undefined) => {
    if (id === null) return;
    if (shown.current !== id) { book.ask(id); return; } // SWR would write into the other key
    void swrMutate(fn as never, { revalidate: false }); book.wrote(id);
  }, [book, id, swrMutate]);
  const settled = useCallback((fn: () => void) => { if (id !== null) book.whenSettled(id, fn); }, [book, id]);
  const overdue = (t: number): number | null => {
    if (id === null || withheld) return null; // nothing on screen
    const s = book.get(id); if (s.okAt === null) return null;
    // a number from a file cannot be signed on, and is older than a ticket's limit in normal use: it has the limit of a display page. A reset gives the read that answers it the same grace as a feed that went away
    const f = feed(), age = t - s.okAt + fileMs;
    return age > limitOf(s, t, poll.oldMs, slowMs, { ...f, droppedAt: s.coveredTo ?? 0 }, ticket && !fileMs, fileMs + READ_LAG_MS) ? age : null;
  };
  const waiting = (t: number): number | null => { const b = from.current.blankAt; return b !== null && t - b > TICKET_LATE_MS ? t - b : null; };
  const readAt = (): number | null => { const at = id === null || withheld ? null : book.get(id).okAt; return at === null ? null : at - fileMs; };
  return { data: withheld ? undefined : swr.data, error: swr.error, mutate, kick, put, amend, settled, overdue, waiting, readAt };
}
