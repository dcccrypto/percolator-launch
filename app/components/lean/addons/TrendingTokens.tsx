"use client";
/** Tokens traded a lot today that can have a market and have none (F34). The create page picks one, the start page launches one. Only what is known of a token is shown. The card stays: while the list is on its way, with nothing in it and when it could not be loaded it says so, and what can be done then. */
import { type FC, type ReactNode, useEffect, useRef, useState } from "react";
import useSWR from "swr";
import { Button, ButtonLink, Card, Figure, Rows } from "../kit";
import { TokenIcon } from "./TokenPicker";
import { flagWords, qualifyingTokens, type TokenResult } from "@/lib/feeds/client";
import { bootTrending, takeBootTrending, takeEarlyPick } from "@/lib/engine/early-create";
import { ACTION, ROW, ROW_FIGURES, ROW_LIQUIDITY, ROW_LIQUIDITY_COMPACT, ROW_NAME, ROW_NOTE, ROW_SYMBOL, ShortHeads } from "./start-look";

/** the names of the columns, in the words and the style of the live markets above */
const Heads: FC = () => (
  <div data-testid="trending-heads" className="flex h-8 items-center gap-3 px-3 text-label text-soft max-sm:hidden">
    <span className="min-w-0 flex-1">Token</span>
    <span className="grid shrink-0 grid-cols-[7rem_5rem] gap-x-3 text-right"><span>Price</span><span>24h</span></span>
    <span className="w-20 shrink-0 text-right" title="The money in the token's pools">Liquidity</span>
    <span aria-hidden="true" className={ACTION} />
  </div>
);

export const TrendingTokens: FC<{ /** not given = the market list is not there yet */ hasMarket?: (mint: string) => boolean; /** the button of a row */ action: (t: TokenResult) => ReactNode; most?: number; /** fewer words: the create page */ compact?: boolean; /** a row that was pressed before the page was there is here now */ onEarly?: (t: TokenResult) => void }> = ({ hasMarket, action, most = 6, compact = false, onEarly }) => {
  // on a first load the <head> script has asked already: its answer is taken once, and what has arrived by now is on the page from the first draw
  const [first] = useState(() => { const list = bootTrending(); return list ? { list, unchecked: !!list.unchecked } : undefined; });
  // an object and not the list itself: SWR compares what it holds, and a mark on an empty list would not count as a change
  const found = useSWR("qualifying-tokens", async () => { const list = (await takeBootTrending()) ?? (await qualifyingTokens()); return { list, unchecked: !!list.unchecked }; }, { revalidateOnFocus: false, dedupingInterval: 60_000, refreshInterval: 60_000, ...(first ? { fallbackData: first } : {}) });
  // a later look that says nothing is not taken over a list that is on the page (a failed one leaves the data as it was)
  const kept = useRef<TokenResult[]>([]); if (found.data?.list.length) kept.current = found.data.list;
  const passed = (found.data?.list.length ? found.data.list : kept.current).filter((t) => t.check.status === "ok");
  // until the market list says which token has a market, only those the server knew to have none are offered: a row does not show and then go
  const open = hasMarket ? passed.filter((t) => !hasMarket(t.mint)) : passed.some((t) => t.free) ? passed.filter((t) => t.free) : passed;
  const tokens = open.slice(0, most);
  // an answer wins over a failure that came after it; a failure with no answer ever is said as one, also while it is asked again
  const state = tokens.length ? "list" : found.data ? "none" : found.error ? "failed" : "loading";
  useEffect(() => {
    if (!onEarly || !tokens.length) return;
    const mint = takeEarlyPick(), t = mint ? tokens.find((x) => x.mint === mint) : undefined;
    if (t) onEarly(t);
  });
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
            <li key={t.mint} data-testid={`trending-${t.mint}`} className={ROW}>
              <TokenIcon token={t} size={32} />
              <span className={ROW_NAME}>
                <span className={ROW_SYMBOL}>{t.symbol}</span>
                {t.check.flags.length || !compact ? <span className={ROW_NOTE}>{t.check.flags.length ? <span className="text-warn">{flagWords(t.check.flags).join(", ")}</span> : t.name}</span> : null}
              </span>
              <span className={ROW_FIGURES}>
                <span>{t.priceUsd === null ? null : <span className="fig whitespace-nowrap">$<Figure kind="price" v={t.priceUsd} /></span>}{t.priceUsd !== null && t.priceAt ? <span data-testid={`trending-from-${t.mint}`} className="block whitespace-nowrap text-label text-warn">from {new Date(t.priceAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span> : null}</span>
                <span className="sm:text-right">{t.change24h == null ? null : <Figure kind="change" v={t.change24h} />}</span>
              </span>
              <span className={`${ROW_LIQUIDITY} ${compact ? ROW_LIQUIDITY_COMPACT : "w-16 sm:w-20 sm:text-body"}`}>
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
