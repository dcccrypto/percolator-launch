"use client";

/**
 * Under the search box of /create, before a token is picked: trending tokens without a market, one press each. Which tokens qualify and the latest markets are behind one "Details". Why a token
 * cannot have a market is said beside that token (TokenPicker).
 */
import { FC } from "react";
import Link from "next/link";
import { type TokenResult } from "@/lib/feeds/client";
import { RULES } from "@/lib/feeds/rules";
import { slotsToText } from "@/lib/engine/slot-time";
import { TrendingTokens } from "./TrendingTokens";
import { TokenImg } from "@/components/lean/app/TokenImg";
import { Icon, ring } from "@/components/lean/kit";
import { dollars } from "./LaunchSettings";

const U = 1_000_000;
const card = `flex min-h-14 w-full items-center gap-3 rounded-btn border border-line px-3 py-2 transition-colors duration-[120ms] hover:border-line-strong hover:bg-raised ${ring}`;

export interface LatestLaunch { market: string; symbol: string; mint: string | null; /** quote atoms in its liquidity now; null = not known */ liquidity: bigint | null; /** slots since it was launched; null = not known */ age: bigint | null }
export interface CreateStartProps { onPick: (t: TokenResult) => void; /** tokens that have a market already: not offered again */ hasMarket: (mint: string) => boolean; latest: LatestLaunch[] }

export const CreateStart: FC<CreateStartProps> = ({ onPick, hasMarket, latest }) => {
  const rules = RULES.devnet;
  return (
    <div data-testid="create-start" className="flex flex-col gap-1">
      <p data-testid="start-which" className="px-3 pb-1 text-soft">For tokens on Solana Mainnet that have traded for {rules.minAgeHours} hours or more, with at least {dollars(rules.minLiquidityUsd)} in their pools. A token made on devnet does not work: the price comes from Mainnet pools. Your market itself runs on devnet, with test money.</p>
      <TrendingTokens compact most={4} hasMarket={hasMarket} action={(t) => (
        /* the whole row presses it: no `relative` here (IconButton has it), or the press would be the arrow alone */
        <button type="button" data-k="icon" data-testid={`start-token-${t.mint}`} onClick={() => onPick(t)} title={t.mint} aria-label={`Pick ${t.symbol}`} className={`inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-btn text-soft after:absolute after:inset-0 ${ring}`}><Icon name="right" /></button>
      )} />
      <details data-testid="start-details" className="rounded-panel bg-panel px-3 text-soft sm:px-5">
        <summary className="flex min-h-11 cursor-pointer select-none items-center justify-center text-ink underline decoration-line-strong underline-offset-4">Details</summary>
        <div data-testid="start-rules" className="space-y-1 pb-3">
          <p className="text-ink">Which tokens qualify</p>
          <p>At least {dollars(rules.minLiquidityUsd)} in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora (DLMM pools do not count). A pool counts for at most twice its smaller side, and not at all when we find that one owner, or three, could empty it or leave too little in it (except the few we let in by name).</p>
          <p>At least {dollars(rules.minQuoteSideUsd)} of SOL or USDC on the other side of one pool.</p>
          <p>Trading for {rules.minAgeHours} hours or more.</p>
          <p>The price is read from the token&apos;s own pools; two are read together only within {rules.maxDisagreement * 100}% of each other.</p>
          <p>Unverified tokens: nobody can mint more or freeze holders.</p>
        </div>
        {latest.length ? (
          <div data-testid="start-latest" className="pb-3">
            <p className="mb-1 text-ink">Just launched</p>
            <ul className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {latest.map((m) => (
                <li key={m.market}>
                  <Link href={`/trade/${m.market}`} data-testid={`start-latest-${m.market}`} className={card}>
                    <TokenImg mint={m.mint} symbol={m.symbol} size={28} />
                    <span className="min-w-0 flex-1"><span className="block truncate font-semibold text-ink">{m.symbol}</span><span className="block truncate text-label tabular-nums text-soft">{[m.liquidity === null ? "" : dollars(Number(m.liquidity) / U), m.age === null ? "" : `${slotsToText(m.age)} ago`].filter(Boolean).join(" · ")}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </details>
    </div>
  );
};
