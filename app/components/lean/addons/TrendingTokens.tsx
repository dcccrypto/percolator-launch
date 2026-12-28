"use client";
/** Tokens traded a lot today that can have a market and have none (F34). The create page picks one, the start page launches one. Only what is known of a token is shown. */
import { type FC, type ReactNode } from "react";
import useSWR from "swr";
import { Card, Figure, Rows } from "../kit";
import { TokenIcon } from "./TokenPicker";
import { flagWords, qualifyingTokens, type TokenResult } from "@/lib/feeds/client";

export const TrendingTokens: FC<{ hasMarket: (mint: string) => boolean; /** the button of a row */ action: (t: TokenResult) => ReactNode; most?: number; /** fewer words: the create page */ compact?: boolean; title?: string; /** where any other token is found */ search?: string }> = ({ hasMarket, action, most = 6, compact = false, title = "Trending", search = "Search for any other." }) => {
  const found = useSWR("qualifying-tokens", () => qualifyingTokens(), { revalidateOnFocus: false, dedupingInterval: 60_000, errorRetryInterval: 60_000 });
  const tokens = (found.data ?? []).filter((t) => t.check.status === "ok" && !hasMarket(t.mint)).slice(0, most), waits = !found.data && !found.error;
  // on the page for launching the empty place is told: the search above still finds any token
  if (!waits && !tokens.length) return compact ? <p data-testid="start-none" className="border-t border-line px-4 py-3 text-soft">{found.error && !found.data ? "Trending tokens could not be read just now." : "No trending token is without a market now."} {search}</p> : null;
  return (
    <Card testid="start-qualifying" title={compact ? title : "Trending tokens without a market"}>
      {waits ? <Rows n={3} h={56} /> : (
        <ul>
          {tokens.map((t) => (
            <li key={t.mint} data-testid={`trending-${t.mint}`} className="relative flex min-h-14 items-center gap-3 border-t border-line px-4 py-1 hover:bg-raised">
              <TokenIcon token={t} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-lead font-semibold text-ink">{t.symbol}</span>
                {t.check.flags.length || !compact ? <span className="block truncate text-label text-soft">{t.check.flags.length ? <span className="text-warn">{flagWords(t.check.flags).join(", ")}</span> : t.name}</span> : null}
              </span>
              <span className="grid shrink-0 justify-items-end sm:grid-cols-[7rem_5rem] sm:items-center sm:gap-x-3">
                <span>{t.priceUsd === null ? null : <span className="fig whitespace-nowrap"><Figure kind="price" v={t.priceUsd} /></span>}</span>
                <span className="sm:text-right">{t.change24h == null ? null : <Figure kind="change" v={t.change24h} />}</span>
              </span>
              <span className="w-16 shrink-0 text-right text-label text-soft sm:w-20">{t.liquidityUsd === null ? null : <><Figure kind="money" short whole v={t.liquidityUsd} className="block" />{compact ? "pool" : "in pools"}</>}</span>
              {action(t)}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
};
