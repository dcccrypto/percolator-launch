"use client";

/** The day of a market in figures. What answers a trader's question (vault, leverage, insurance, room, cost) stands in MarketAnswers and is not said a second time here. */
import type { FC } from "react";
import { pct } from "@/lib/engine/addons/seat/cost";
import { tokenPxText, tokensPer, usdPxText } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { Fact, Facts } from "../../kit";
import { volumeText } from "../shared";
import { Funding, OpenInterest, useMarketDay } from "./MarketBar";

export const MarketFigures: FC<{ it: MarketItem }> = ({ it }) => {
  const { s, own, dex } = useMarketDay(it), per = tokensPer(it), forced = it.bySeat ? it.coreState?.liqFeeBps : undefined;
  return (
    <Facts boxed>
      <Fact label="Mark, on chain" help={`Liquidations are checked at it. ${forced ? `They fill ${pct(forced)} worse than it, or at the token's price if that is worse. ` : ""}It follows the live price in steps: a short spike is less likely to close yours, but it can. Profit is shown at the live price.`}>{tokenPxText(it.opening ? null : it.markPrice, per)}</Fact>
      <Fact label="24h high" testid="lean-high">{s?.high24h ? usdPxText(s.high24h) : "–"}</Fact>
      <Fact label="24h low" testid="lean-low">{s?.low24h ? usdPxText(s.low24h) : "–"}</Fact>
      {dex !== undefined ? <Fact label="Volume, all DEXs" help="Traded in the token's own pools in the last 24 hours, not on this market.">{volumeText(dex)}</Fact> : null}
      <Fact label="Volume here, 24h">{volumeText(own)}</Fact>
      <Fact label="Open interest" sub="long / short"><OpenInterest it={it} /></Fact>
      <Fact label="Funding 1h" help="When there is funding, longs and shorts pay it to each other, to keep the price near the token's."><Funding it={it} /></Fact>
      <Fact label="Funding 8h" testid="lean-funding-8h"><Funding it={it} hours={8} /></Fact>
    </Facts>
  );
};
