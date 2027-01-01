"use client";
/** Tokens traded a lot today that can have a market and have none (F34). The create page picks one, the start page launches one. Only what is known of a token is shown. The card stays: while the list is on its way, with nothing in it and when it could not be loaded it says so, and what can be done then. */
import { type FC, type ReactNode, useRef } from "react";
import useSWR from "swr";
import { Button, ButtonLink, Card, Figure, Rows } from "../kit";
import { TokenIcon } from "./TokenPicker";
import { flagWords, qualifyingTokens, type TokenResult } from "@/lib/feeds/client";

/** one width for the button of every row, so the names stand over their figures */
const ACTION = "flex w-16 shrink-0 justify-end";
/** the names of the columns, in the words and the style of the live markets above */
const Heads: FC = () => (
  <div data-testid="trending-heads" className="flex h-8 items-center gap-3 px-3 text-label text-soft max-sm:hidden">
    <span className="min-w-0 flex-1">Token</span>
    <span className="grid shrink-0 grid-cols-[7rem_5rem] gap-x-3 text-right"><span>Price</span><span>24h</span></span>
    <span className="w-20 shrink-0 text-right" title="The money in the token's pools">Liquidity</span>
    <span aria-hidden="true" className={ACTION} />
  </div>
);

/** the short list of the create page, and every phone: the price stands over its change there */
const ShortHeads: FC<{ compact: boolean }> = ({ compact }) => (
  <div data-testid={compact ? "trending-heads" : "trending-heads-phone"} className={`flex h-8 items-center gap-3 px-3 text-label text-soft ${compact ? "" : "sm:hidden"}`}>
    <span className="min-w-0 flex-1">Token</span>
    <span className="grid shrink-0 justify-items-end sm:grid-cols-[7rem_5rem] sm:gap-x-3 max-sm:flex max-sm:gap-1"><span>Price</span><span className="sm:hidden">/</span><span>24h</span></span>
    <span className={`shrink-0 text-right ${compact ? "w-[5.5rem]" : "w-16 sm:w-20"}`} title="The money in the token's pools">Liquidity</span>
    <span aria-hidden="true" className={compact ? "size-8 shrink-0" : ACTION} />
  </div>
);

export const TrendingTokens: FC<{ hasMarket: (mint: string) => boolean; /** the button of a row */ action: (t: TokenResult) => ReactNode; most?: number; /** fewer words: the create page */ compact?: boolean }> = ({ hasMarket, action, most = 6, compact = false }) => {
  // an object and not the list itself: SWR compares what it holds, and a mark on an empty list would not count as a change
  const found = useSWR("qualifying-tokens", async () => { const list = await qualifyingTokens(); return { list, unchecked: !!list.unchecked }; }, { revalidateOnFocus: false, dedupingInterval: 60_000, refreshInterval: 60_000 });
  // a later look that says nothing is not taken over a list that is on the page (a failed one leaves the data as it was)
  const kept = useRef<TokenResult[]>([]); if (found.data?.list.length) kept.current = found.data.list;
  const tokens = (found.data?.list.length ? found.data.list : kept.current).filter((t) => t.check.status === "ok" && !hasMarket(t.mint)).slice(0, most);
  // an answer wins over a failure that came after it; a failure with no answer ever is said as one, also while it is asked again
  const state = tokens.length ? "list" : found.data ? "none" : found.error ? "failed" : "loading";
  return (
    <Card testid="start-qualifying" title={compact ? "Trending" : "Trending tokens without a market"}
      right={compact || state === "list" ? undefined : <ButtonLink href="/create" size="s" kind={state === "none" ? "act" : undefined} data-testid="trending-launch">Launch a market</ButtonLink>}>
      {state === "list" || state === "loading" ? <>{compact ? null : <Heads />}<ShortHeads compact={compact} /></> : null}
      {state === "loading" ? <Rows n={3} h={56} words="Looking for tokens…" /> : state === "none" ? (
        <p data-testid="trending-empty" className="border-t border-line px-3 py-4 text-soft">{found.data?.unchecked ? "Not all trending tokens could be checked just now, so there is none to show yet." : "No trending token is open for a new market right now."}{compact ? " You can still search for one above." : ""}</p>
      ) : state === "failed" ? (
        <div data-testid="trending-failed" className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-3 py-3">
          <p className="text-soft">The list of trending tokens could not be loaded.</p>
          <Button size="s" busy={found.isValidating} busyText="Trying…" onClick={() => void found.mutate()}>Try again</Button>
        </div>
      ) : (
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
              <span className={`shrink-0 text-right text-label text-soft ${compact ? "w-[5.5rem] whitespace-nowrap" : "w-16 sm:w-20 sm:text-body"}`}>
                {t.liquidityUsd === null ? null : <Figure kind="money" short whole v={t.liquidityUsd} className={compact ? "block" : "block sm:text-ink"} />}
                {compact && t.volume24hUsd != null ? <span data-testid={`start-token-traded-${t.mint}`} className="block"><Figure kind="money" short whole v={t.volume24hUsd} /> traded</span> : null}
              </span>
              {compact ? action(t) : <span className={ACTION}>{action(t)}</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
};
