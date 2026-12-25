"use client";

/**
 * One line, shown only when the page cannot vouch for its numbers: the push feed is not live AND the last chain read of the lists is older than its limit
 * (reads failing, a throttled RPC, a sleeping laptop). It says how old the numbers are instead of letting them look current. Nothing is shown in the normal case.
 */
import { useEffect, useState } from "react";
import { useFeedLive } from "@/hooks/lean/useFeed";
import { CHAIN_READ_LIMIT_MS, ageOf, isCurrent } from "@/lib/feed/limits";

/** `readAt`: when the page's lists were last read from the chain (ms since epoch), null = not yet */
export function DataAgeStrip({ readAt }: { readAt: number | null }) {
  const live = useFeedLive();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 5_000); return () => clearInterval(t); }, []);
  if (live || readAt === null) return null;
  const age = ageOf(readAt, now);
  if (isCurrent(age, CHAIN_READ_LIMIT_MS)) return null;
  const mins = Math.max(1, Math.round(age / 60_000));
  return <div role="status" data-testid="data-age-strip" className="mb-2 rounded-sm border border-[var(--border)] px-3 py-1.5 text-xs opacity-80">Prices and limits shown were last read {mins} min ago. Trading reads them again before it sends.</div>;
}
