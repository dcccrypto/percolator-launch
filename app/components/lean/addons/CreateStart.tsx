"use client";

/**
 * Under the search box of /create, before a token is picked: trending tokens without a market, one press each, and the markets that others just launched. Which tokens qualify is behind one press. Why a token
 * cannot have a market is said beside that token (TokenPicker).
 */
import { FC } from "react";
import { Link } from "@/components/lean/kit/link";
import { type TokenResult } from "@/lib/feeds/client";
import { RULES } from "@/lib/feeds/rules";
import { slotsToText } from "@/lib/engine/slot-time";
import { TrendingTokens } from "./TrendingTokens";
import { TokenImg } from "@/components/lean/app/TokenImg";
import { Icon, ring, ringIn } from "@/components/lean/kit";
import { dollars } from "./LaunchSettings";

const U = 1_000_000;

export interface LatestLaunch { market: string; symbol: string; mint: string | null; /** quote atoms in its liquidity now; null = not known */ liquidity: bigint | null; /** slots since it was launched; null = not known */ age: bigint | null }
export interface CreateStartProps { onPick: (t: TokenResult) => void; /** tokens that have a market already: not offered again */ hasMarket: (mint: string) => boolean; latest: LatestLaunch[]; /** under a token that was refused: only what would work in its place */ instead?: boolean }

export const CreateStart: FC<CreateStartProps> = ({ onPick, hasMarket, latest, instead }) => {
  const rules = RULES.devnet;
  return (
    <div data-testid="create-start" className="flex flex-col lg:max-w-[720px]">
      <TrendingTokens compact {...(instead ? { title: "These would work", search: "Press Change to search for any other." } : {})} most={instead ? 3 : 4} hasMarket={hasMarket} action={(t) => (
        /* the whole row presses it: no `relative` here (IconButton has it), or the press would be the arrow alone */
        <button type="button" data-k="icon" data-testid={`start-token-${t.mint}`} onClick={() => onPick(t)} title={t.mint} aria-label={`Pick ${t.symbol}`} className={`inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-btn text-soft after:absolute after:inset-0 ${ring}`}><Icon name="right" /></button>
      )} />
      {latest.length ? (
        <section data-testid="start-latest" aria-label="Just launched" className="border-t border-line">
          <h2 className="px-4 pb-1.5 pt-3 text-lead font-semibold text-ink">Just launched</h2>
          <ul>
            {latest.map((m) => (
              <li key={m.market}>
                <Link href={`/trade/${m.market}`} data-testid={`start-latest-${m.market}`} className={`flex min-h-12 items-center gap-3 border-t border-line px-4 py-1 hover:bg-raised ${ringIn}`}>
                  <TokenImg mint={m.mint} symbol={m.symbol} size={24} />
                  <span className="min-w-0 flex-1 truncate font-semibold text-ink">{m.symbol}</span>
                  <span className="fig text-cell text-soft">{m.liquidity === null ? "–" : `${dollars(Number(m.liquidity) / U)} vault`}</span>
                  <span className="w-20 text-right text-label tabular-nums text-soft">{m.age === null ? "" : `${slotsToText(m.age)} ago`}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <details data-testid="start-details" className="group border-t border-line px-4 text-soft">
        <summary className={`flex min-h-11 cursor-pointer select-none list-none items-center gap-1.5 rounded-[3px] text-ink [&::-webkit-details-marker]:hidden ${ring}`}><Icon name="right" size={14} className="transition-transform duration-[120ms] group-open:rotate-90 motion-reduce:transition-none" />Which tokens qualify</summary>
        <div data-testid="start-rules" className="space-y-1 pb-3">
          <p>At least {dollars(rules.minLiquidityUsd)} in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora (DLMM pools do not count).</p>
          <p>At least {dollars(rules.minQuoteSideUsd)} of SOL or USDC on the other side of one pool.</p>
          <p>Trading for {rules.minAgeHours} hours or more.</p>
          <p>The price is read from the token&apos;s own pools; two are read together only within {rules.maxDisagreement * 100}% of each other.</p>
          <p>Unverified tokens: nobody can mint more or freeze holders.</p>
        </div>
      </details>
    </div>
  );
};
