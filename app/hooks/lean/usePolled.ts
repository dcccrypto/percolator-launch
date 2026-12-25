"use client";

/**
 * One polled chain or indexer read (SWR) whose interval may be stretched while the push feed covers it.
 * - The next read is due by the age of the last one (lib/feed/reads.ts), looked at every second, so a feed that flaps cannot postpone it.
 * - `ticket`: an amount on this page is sized, priced or limited by this read. It then keeps `oldMs` whatever the feed says, and a value left over from a page that read it slowly is held back
 *   (as "not loaded yet") until a new read is in, so no order is ever sized from a number older than the old interval allowed.
 * - Never polls a hidden or offline page, like SWR; SWR itself still reads on mount, on focus and after a failure.
 */
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import useSWR, { useSWRConfig, type SWRConfiguration, type SWRResponse } from "swr";
import { SAFETY_READ_MS, readLimitMs } from "@/lib/feed/limits";
import { feedDroppedAt, feedQuietSince } from "@/lib/feed/store";
import { DUE_TICK_MS, bookOf, isDue, type ReadBook } from "@/lib/feed/reads";

export interface PollOpts {
  oldMs: number;
  slowMs?: number;
  /** the feed may stand in for reads here (default false: always `oldMs`) */
  maySlow?: boolean;
  /** see above (default true: the safe answer) */
  ticket?: boolean;
  /** since when the feed covers this read; default: the feed as a whole */
  quietSince?: () => number | null;
}
export interface Polled<T> extends Pick<SWRResponse<T>, "data" | "error" | "mutate"> {
  /** read again now, unless a read already started in this very moment (several hooks on one key hear the same event) */
  reread: () => void;
  /** run `fn` when no read is in flight */
  settled: (fn: () => void) => void;
  /** age of the data on screen when it is over its limit, else null */
  overdue: (now: number) => number | null;
  /** when the read behind the data on screen ended; null = no data yet */
  readAt: () => number | null;
}
const active = (): boolean => (typeof document === "undefined" || document.visibilityState !== "hidden") && (typeof navigator === "undefined" || navigator.onLine !== false);

/** `id`: a string of its own per key (null with a null key) */
export function usePolled<T>(key: unknown, id: string | null, fetcher: () => Promise<T> | T, swrOpts: SWRConfiguration, poll: PollOpts): Polled<T> {
  const { cache } = useSWRConfig();
  const book: ReadBook = bookOf(cache as object);
  const ticket = poll.ticket ?? true, slowAllowed = !ticket && !!poll.maySlow;
  const swr = useSWR<T>(id === null ? null : (key as string), () => book.run(id!, fetcher), { ...swrOpts, refreshInterval: 0, onSuccess: () => { if (id !== null) book.accepted(id); } });
  const { mutate } = swr;

  // a ticket opens on a value that was read slowly: hold it back until the next read is in
  const held = useRef<{ id: string | null; ticket: boolean; okAt: number | null }>({ id: null, ticket: false, okAt: null });
  if (held.current.id !== id || held.current.ticket !== ticket) {
    const okAt = id === null ? null : book.get(id).okAt;
    held.current = { id, ticket, okAt: ticket && okAt !== null && Date.now() - okAt > poll.oldMs + DUE_TICK_MS ? okAt : null };
  }
  const withheld = useSyncExternalStore(book.subscribe, () => id !== null && held.current.okAt !== null && book.get(id).okAt === held.current.okAt, () => false);

  const now = useRef(poll); now.current = poll;
  const tick = useCallback(() => {
    if (id === null || !active()) return;
    const p = now.current, quiet = slowAllowed ? (p.quietSince ?? feedQuietSince)() : null;
    if (isDue(book.get(id), Date.now(), p.oldMs, p.slowMs ?? SAFETY_READ_MS, { quietSince: quiet, droppedAt: feedDroppedAt() })) void mutate();
  }, [book, id, mutate, slowAllowed]);
  useEffect(() => { if (id === null) return; tick(); const t = setInterval(tick, DUE_TICK_MS); return () => clearInterval(t); }, [id, tick]);

  const reread = useCallback(() => { if (id !== null && !(book.get(id).inflight && book.get(id).startedAt >= Date.now())) void mutate(); }, [book, id, mutate]);
  const settled = useCallback((fn: () => void) => { if (id !== null) book.whenSettled(id, fn); }, [book, id]);
  const limit = readLimitMs(poll.oldMs, slowAllowed ? (poll.slowMs ?? SAFETY_READ_MS) : 0);
  const overdue = (t: number): number | null => { const at = id === null ? null : book.get(id).okAt; return at !== null && t - at > limit ? t - at : null; };
  const readAt = (): number | null => (id === null ? null : book.get(id).okDoneAt);
  return { data: withheld ? undefined : swr.data, error: swr.error, mutate, reread, settled, overdue, readAt };
}
