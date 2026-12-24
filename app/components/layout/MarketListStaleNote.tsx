"use client";

/**
 * RC8.4: when /api/markets answered from its last good copy (the chain read was slow or failed), say so with the
 * copy's time. Renders nothing for a live list.
 */
import { type FC, useSyncExternalStore } from "react";
import { marketListAsOf } from "@/lib/markets-list-client";

export const marketListStaleText = (asOfMs: number, locale?: string): string =>
  `Market list from ${new Date(asOfMs).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })} — refreshing`;

export const MarketListStaleNote: FC<{ asOfMs?: number | null }> = ({ asOfMs }) => {
  const stored = useSyncExternalStore(marketListAsOf.subscribe, marketListAsOf.getSnapshot, marketListAsOf.getServerSnapshot);
  const at = asOfMs ?? stored;
  if (at === null) return null;
  return (
    <p data-testid="market-list-stale" role="status" className="text-[11px] text-[var(--text-muted)]">
      {marketListStaleText(at)}
    </p>
  );
};
