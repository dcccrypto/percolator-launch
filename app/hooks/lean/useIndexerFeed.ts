"use client";

/**
 * The one data hook for live indexer rows. `connected` says the push stream is up; while it is, a page may poll slowly (`pollMs(connected, fastMs)`), while it is not, it polls as before.
 * `onEvent` gets trades/markets/marks the moment the indexer has them; a `reset` means "read your lists again".
 * No indexer url on this build (indexerUrl() null) = never connects and `connected` stays false.
 */
import { useEffect, useRef, useState } from "react";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { onVisibility, subscribeIndexerFeed, type IndexerFeedEvent } from "@/lib/engine/indexer-feed";

/** polling interval for a list that the stream also keeps fresh: slow while connected, the old interval otherwise */
export const pollMs = (connected: boolean, fastMs: number, slowMs = 60_000): number => (connected ? Math.max(fastMs, slowMs) : fastMs);

export function useIndexerFeed(onEvent?: (e: IndexerFeedEvent) => void, filter?: { trader?: string; market?: string }): { connected: boolean } {
  const [connected, setConnected] = useState(false);
  const cb = useRef(onEvent); cb.current = onEvent;
  const trader = filter?.trader, market = filter?.market;
  useEffect(() => {
    const base = indexerUrl();
    if (!base) return;
    const stop = subscribeIndexerFeed(base, (e) => cb.current?.(e), setConnected, { trader, market });
    document.addEventListener("visibilitychange", onVisibility);
    return () => { document.removeEventListener("visibilitychange", onVisibility); stop(); };
  }, [trader, market]);
  return { connected };
}
