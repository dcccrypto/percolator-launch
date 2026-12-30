"use client";

/** All the rest about a market: the figures the bar has no room for, its limits and rules, its addresses. */
import type { FC } from "react";
import { MintChip } from "../../addons/TokenPicker";
import { flagWords } from "@/lib/feeds/client";
import { tokenPxText, tokensPer, usdPxText } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { AddressLine, Fact, Facts, Sheet, moneyText } from "../../kit";
import { maxLevText, volumeText, type useOrderedMarkets } from "../shared";
import { Funding, OpenInterest, useMarketDay } from "../trade/MarketBar";
import { MarketInfo, pct } from "../trade/MarketInfo";

export const MarketFigures: FC<{ it: MarketItem }> = ({ it }) => {
  const { s, own, dex } = useMarketDay(it), per = tokensPer(it), forced = it.coreState?.liqFeeBps;
  return (
    <Facts boxed>
      <Fact label="Mark, on chain" help={`Liquidations are checked at it. ${forced ? `They fill ${pct(forced)} worse than it, or at the token's price if that is worse. ` : ""}It follows the live price in steps: a short spike is less likely to close yours, but it can. Profit is shown at the live price.`}>{tokenPxText(it.opening ? null : it.markPrice, per)}</Fact>
      <Fact label="24h high" testid="lean-high">{s?.high24h ? usdPxText(s.high24h) : "–"}</Fact>
      <Fact label="24h low" testid="lean-low">{s?.low24h ? usdPxText(s.low24h) : "–"}</Fact>
      {dex !== undefined ? <Fact label="Volume, all DEXs" help="Traded in the token's own pools in the last 24 hours, not on this market.">{volumeText(dex)}</Fact> : null}
      <Fact label="Volume here, 24h">{volumeText(own)}</Fact>
      <Fact label="Open interest" sub="long / short"><OpenInterest it={it} /></Fact>
      <Fact label="Funding 1h" help="Paid all the time between longs and shorts, so that the price stays near the token's."><Funding it={it} /></Fact>
      <Fact label="Funding 8h" testid="lean-funding-8h"><Funding it={it} hours={8} /></Fact>
      <Fact label="Highest leverage" help="Grows with the vault of this market.">{maxLevText(it)}</Fact>
      <Fact label="Vault">{moneyText(it.limitsInput?.lpEquity ?? null)}</Fact>
      <Fact label="Insurance fund" help="Money that pays first when a trader loses more than they put in.">{moneyText(it.coreState?.buffer ?? null)}</Fact>
    </Facts>
  );
};
export const InfoSheet: FC<{ open: boolean; onClose: () => void; it: MarketItem; name: string; m: ReturnType<typeof useOrderedMarkets>; /** the rules stand in the panel under the chart while the market is set up */ bare?: boolean }> = ({ open, onClose, it, name, m, bare }) => (
  <Sheet open={open} onClose={onClose} title={name} keep testid="lean-market-more-panel" width={420}>
    <MarketFigures it={it} />
    <div className="mt-3 flex flex-col gap-2">
      {it.mint ? <div data-testid="lean-token-line" className="flex flex-wrap items-center gap-2 text-label text-soft">Token <MintChip mint={it.mint} />{it.flags?.length ? <span>{flagWords(it.flags).join(", ")}</span> : null}</div> : null}
      <AddressLine address={it.address.toBase58()} />
    </div>
    {bare ? null : <div className="-mx-4 mt-3 border-t border-line"><MarketInfo it={it} m={m} /></div>}
  </Sheet>
);
