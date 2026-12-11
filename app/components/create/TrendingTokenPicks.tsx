"use client";

/**
 * ux-1209 F6: the create wizard opened on an empty "Paste mint address…" field, so a first-time creator had to know a
 * mint before anything else. The landing page already lists trending Solana tokens that have no market yet (same API,
 * same exclusion as components/landing/TrendingTokensRail.tsx); the wizard now offers the top few as one-tap picks.
 * Picking one only fills the field: the wizard's own pool lookup and duplicate check still decide.
 */
import { useMemo, type FC } from "react";
import useSWR from "swr";
import { useAllMarketStats } from "@/hooks/useAllMarketStats";
import { rankForTimeframe, type TrendingTokensResult } from "@/lib/trending-tokens";

export const TRENDING_PICKS_MAX = 5;

const fetcher = (url: string): Promise<TrendingTokensResult> =>
  fetch(url).then((r) => {
    if (!r.ok) throw new Error(`trending ${r.status}`);
    return r.json();
  });

export const TrendingTokenPicks: FC<{ onPick: (mint: string) => void }> = ({ onPick }) => {
  const { data } = useSWR<TrendingTokensResult>("/api/trending-tokens", fetcher, { revalidateOnFocus: false, dedupingInterval: 30_000 });
  const { statsMap, loading: statsLoading, error: statsError } = useAllMarketStats();
  // Council ux1209-4038 r1 #9: nothing is offered as "no market yet" until the market list is known.
  // Council r2 W5: if the list FAILED nothing can be called "no market yet", so no picks then (the field still works).
  const marketsKnown = !statsError && (!statsLoading || statsMap.size > 0);
  const picks = useMemo(() => {
    if (!marketsKnown) return [];
    const listed = new Set<string>();
    for (const m of statsMap.values()) if (m.mainnet_ca) listed.add(m.mainnet_ca);
    return rankForTimeframe((data?.tokens ?? []).filter((t) => !listed.has(t.mint)), "1h").slice(0, TRENDING_PICKS_MAX);
  }, [data, statsMap, marketsKnown]);
  // Nothing to offer (loading, source down, all listed): the field alone, as before. Never a spinner in the way.
  if (picks.length === 0) return null;
  return (
    <div data-testid="wizard-trending-picks" className="mt-2">
      <p className="text-[10px] text-[var(--text-secondary)]">No address handy? Trending on Solana, no market yet:</p>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {picks.map((t) => (
          <button
            key={t.mint}
            type="button"
            data-testid="wizard-trending-pick"
            onClick={() => onPick(t.mint)}
            title={`${t.name} · ${t.mint}`}
            className="rounded-sm border border-[var(--border)] px-2 py-1 text-[11px] font-semibold text-[var(--text)] transition-colors hover:border-[var(--accent)]/50 hover:text-[var(--accent-text)]"
          >
            {t.symbol}
          </button>
        ))}
      </div>
    </div>
  );
};
