"use client";

/**
 * Under the search box of /create, before a token is picked: tokens that can have a market now, one press each, and the latest markets. What a creator puts in and gets back is shown where it is
 * decided (LaunchSettings); why a token cannot have a market is said beside that token (TokenPicker), and the whole rule is folded in here.
 */
import { FC } from "react";
import Link from "next/link";
import useSWR from "swr";
import { qualifyingTokens, type TokenResult } from "@/lib/feeds/client";
import { RULES } from "@/lib/feeds/rules";
import { slotsToText } from "@/lib/engine/slot-time";
import { TokenIcon } from "./TokenPicker";
import { TokenImg } from "@/components/lean/app/TokenImg";
import { Button, Card, Help, Rows, ring } from "@/components/lean/kit";
import { dollars } from "./LaunchSettings";

const U = 1_000_000;
const short = (v: number) => (v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `$${Math.round(v / 1_000)}k` : `$${Math.round(v)}`);
const card = `flex min-h-14 w-full items-center gap-3 rounded-btn border border-line px-3 py-2 transition-colors duration-[120ms] hover:border-line-strong hover:bg-raised ${ring}`;

export interface LatestLaunch { market: string; symbol: string; mint: string | null; /** quote atoms in its liquidity now; null = not known */ liquidity: bigint | null; /** slots since it was launched; null = not known */ age: bigint | null }
export interface CreateStartProps { onPick: (t: TokenResult) => void; /** tokens that have a market already: not offered again */ hasMarket: (mint: string) => boolean; latest: LatestLaunch[] }

export const CreateStart: FC<CreateStartProps> = ({ onPick, hasMarket, latest }) => {
  const found = useSWR("qualifying-tokens", () => qualifyingTokens(), { revalidateOnFocus: false, dedupingInterval: 60_000, refreshInterval: 60_000 });
  const tokens = (found.data ?? []).filter((t) => !hasMarket(t.mint)).slice(0, 6), rules = RULES.devnet;
  return (
    <div data-testid="create-start" className="flex flex-col gap-1">
      <p data-testid="start-rules" className="flex items-center gap-1.5 px-3 py-2 text-soft">Which tokens qualify?
        <Help label="which tokens qualify">
          <span className="block space-y-1">
            <span className="block">At least {dollars(rules.minLiquidityUsd)} in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora (DLMM pools do not count).</span>
            <span className="block">At least {dollars(rules.minQuoteSideUsd)} of SOL or USDC on the other side of one pool.</span>
            <span className="block">Trading for {rules.minAgeHours} hours or more.</span>
            <span className="block">The pool&apos;s price is within {rules.maxDisagreement * 100}% of the token&apos;s market price.</span>
            <span className="block">Unverified tokens: nobody can mint more or freeze holders.</span>
          </span>
        </Help>
      </p>
      {found.isLoading || tokens.length ? (
        <Card testid="start-qualifying" title="Ready for a market">
          {found.isLoading ? <Rows n={3} h={56} /> : (
            <ul>
              {tokens.map((t) => (
                <li key={t.mint} className="relative flex min-h-14 items-center gap-3 border-t border-line px-3 hover:bg-raised">
                  <TokenIcon token={t} size={32} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-lead font-semibold text-ink">{t.symbol}</span><span className="block truncate text-label text-soft">{t.name}</span></span>
                  {t.liquidityUsd === null && (t.volume24hUsd ?? null) === null ? null : (
                    <span className="shrink-0 text-right text-label text-soft">
                      {t.liquidityUsd === null ? null : <span className="block"><span className="fig text-body text-ink">{short(t.liquidityUsd)}</span> in pools</span>}
                      {(t.volume24hUsd ?? null) === null ? null : <span data-testid={`start-token-traded-${t.mint}`} className="block"><span className="fig text-body text-ink">{short(t.volume24hUsd as number)}</span> traded today</span>}
                    </span>
                  )}
                  {/* the whole row presses it */}
                  <Button data-testid={`start-token-${t.mint}`} onClick={() => onPick(t)} title={t.mint} aria-label={`Pick ${t.symbol}`} className="after:absolute after:inset-0">Pick</Button>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
      {latest.length ? (
        <Card testid="start-latest" title="Just launched" pad>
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
        </Card>
      ) : null}
    </div>
  );
};
