"use client";
/** Tokens traded a lot today that can have a market and have none (F34). The create page picks one, the start page launches one. Only what is known of a token is shown. */
import { type FC, type ReactNode } from "react";
import useSWR from "swr";
import { Card, Figure, Rows } from "../kit";
import { TokenIcon } from "./TokenPicker";
import { flagWords, qualifyingTokens, type TokenResult } from "@/lib/feeds/client";

export const TrendingTokens: FC<{ hasMarket: (mint: string) => boolean; /** the button of a row */ action: (t: TokenResult) => ReactNode; most?: number; /** fewer words: the create page */ compact?: boolean }> = ({ hasMarket, action, most = 6, compact = false }) => {
  const found = useSWR("qualifying-tokens", () => qualifyingTokens(), { revalidateOnFocus: false, dedupingInterval: 60_000, refreshInterval: 60_000 });
  const tokens = (found.data ?? []).filter((t) => t.check.status === "ok" && !hasMarket(t.mint)).slice(0, most);
  if (!found.isLoading && !tokens.length) return null;
  return (
    <Card testid="start-qualifying" title={compact ? "Trending" : "Trending tokens without a market"}>
      {found.isLoading ? <Rows n={3} h={56} /> : (
        <ul>
          {tokens.map((t) => (
            <li key={t.mint} data-testid={`trending-${t.mint}`} className="relative flex min-h-14 items-center gap-3 border-t border-line px-3 py-1 hover:bg-raised">
              <TokenIcon token={t} size={32} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-lead font-semibold text-ink">{t.symbol}</span>
                {t.check.flags.length || !compact ? <span className="block truncate text-label text-soft">{t.check.flags.length ? <span className="text-warn">{flagWords(t.check.flags).join(", ")}</span> : t.name}</span> : null}
              </span>
              <span className="grid shrink-0 justify-items-end sm:grid-cols-[7rem_5rem] sm:items-center sm:gap-x-3">
                <span>{t.priceUsd === null ? null : <span className="fig whitespace-nowrap">$<Figure kind="price" v={t.priceUsd} /></span>}</span>
                <span className="sm:text-right">{t.change24h == null ? null : <Figure kind="change" v={t.change24h} />}</span>
              </span>
              {compact ? (
                <span className="w-[5.5rem] shrink-0 whitespace-nowrap text-right text-label text-soft">
                  {t.liquidityUsd === null ? null : <span className="block"><Figure kind="money" short whole v={t.liquidityUsd} /> pool</span>}
                  {t.volume24hUsd == null ? null : <span data-testid={`start-token-traded-${t.mint}`} className="block"><Figure kind="money" short whole v={t.volume24hUsd} /> traded</span>}
                </span>
              ) : <span className="w-16 shrink-0 text-right text-label text-soft sm:w-20">{t.liquidityUsd === null ? null : <><Figure kind="money" short whole v={t.liquidityUsd} className="block" />in pools</>}</span>}
              {action(t)}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
};
