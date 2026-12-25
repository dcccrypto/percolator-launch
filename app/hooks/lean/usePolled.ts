"use client";

/**
 * One polled chain or indexer read (SWR) whose interval may be stretched while the push feed covers it. The rules (a), (b), (c) are in lib/feed/reads.ts.
 * - The next read is due by the age of the last one, looked at every second, so a feed that flaps cannot postpone it.
 * - `ticket`: an amount on this page is sized, priced or limited by this read. It then keeps `oldMs` whatever the feed says, and a value left over from a page that read it slowly is held back
 *   (as "not loaded yet") until a new read is in, so no order is ever sized from a number older than the old interval allowed.
 * - A value whose read time is not known is "not loaded yet" on every page.
 * - Never polls a hidden or offline page, like SWR; SWR itself still reads on mount, on focus and after a failure.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig, type SWRConfiguration, type SWRResponse } from "swr";
import { leanErrorRetry } from "@/lib/engine/poll";
import { HOLD_SLACK_MS, SAFETY_READ_MS } from "@/lib/feed/limits";
import { feedDroppedAt, feedQuietSince } from "@/lib/feed/store";
import { DUE_TICK_MS, bookOf, isAskDue, isDue, limitOf, type FeedState, type ReadBook } from "@/lib/feed/reads";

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
  /** when the read behind the data on screen ended; null = no data yet */
  readAt: () => number | null;
}
const active = (): boolean => (typeof document === "undefined" || document.visibilityState !== "hidden") && (typeof navigator === "undefined" || navigator.onLine !== false);

/** `id`: a string of its own per key (null with a null key) */
export function usePolled<T>(key: unknown, id: string | null, fetcher: () => Promise<T> | T, swrOpts: SWRConfiguration, poll: PollOpts<T>): Polled<T> {
  const { cache } = useSWRConfig();
  const book: ReadBook = bookOf(cache as object);
  const ticket = poll.ticket ?? true, slowMs = !ticket && poll.maySlow ? poll.slowMs ?? SAFETY_READ_MS : 0;
  const swr = useSWR<T>(id === null ? null : (key as string), () => book.run(id!, fetcher, poll.partial), {
    ...swrOpts, refreshInterval: 0, onSuccess: () => { if (id !== null) book.accepted(id); },
    // one chain of retries per key: a retry is dropped once another read has started since the failure
    onErrorRetry: (err, k, cfg, again, o) => {
      if (id === null) return;
      const at = book.get(id).startedAt;
      (swrOpts.onErrorRetry ?? leanErrorRetry)(err, k, cfg as never, (r) => (book.get(id).startedAt === at ? again(r) : undefined), o);
    },
  });
  const { mutate: swrMutate } = swr;
  /** the key on screen now: SWR's mutate acts on that one, whichever render it came from */
  const shown = useRef(id); shown.current = id;

  // a ticket opens on a value that was read slowly: hold it back until the next read is in
  const held = useRef<{ id: string | null; ticket: boolean; okAt: number | null; at: number }>({ id: null, ticket: false, okAt: null, at: 0 });
  if (held.current.id !== id || held.current.ticket !== ticket) {
    const okAt = id === null ? null : book.get(id).okAt, at = Date.now();
    held.current = { id, ticket, okAt: ticket && okAt !== null && at - okAt > poll.oldMs + HOLD_SLACK_MS ? okAt : null, at };
  }
  const isHeld = (): boolean => id !== null && held.current.okAt !== null && book.get(id).okAt === held.current.okAt;
  const withheld = useSyncExternalStore(book.subscribe, () => id !== null && (book.get(id).okAt === null || isHeld()), () => false);

  const now = useRef(poll); now.current = poll;
  const feed = (): FeedState => ({ quietSince: slowMs ? (now.current.quietSince ?? feedQuietSince)() : null, droppedAt: feedDroppedAt() });
  const look = useRef<() => void>(() => {});
  look.current = () => {
    if (id === null || shown.current !== id || !active()) return;
    const s = book.get(id), t = Date.now();
    if (isAskDue(s, t) || isDue(s, t, now.current.oldMs, slowMs, feed(), isHeld() ? held.current.at : null)) void swrMutate();
  };
  useEffect(() => { if (id === null) return; const go = () => look.current(); go(); const t = setInterval(go, DUE_TICK_MS); return () => clearInterval(t); }, [id, ticket, slowMs]);

  const kick = useCallback(() => {
    if (id === null) return;
    const first = book.ask(id); // kept with the key: if another key is on screen by then, whoever shows this one next reads it
    if (!book.get(id).inflight) { if (shown.current === id) look.current(); } else if (first) book.whenSettled(id, () => { if (shown.current === id) look.current(); });
  }, [book, id]);
  const mutate = useCallback(() => swrMutate(), [swrMutate]);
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
    return t - s.okAt > limitOf(s, t, poll.oldMs, slowMs, feed(), ticket) ? t - s.okAt : null;
  };
  const readAt = (): number | null => (id === null || withheld ? null : book.get(id).okDoneAt);
  return { data: withheld ? undefined : swr.data, error: swr.error, mutate, kick, put, amend, settled, overdue, readAt };
}
