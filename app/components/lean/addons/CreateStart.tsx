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
import { ring } from "@/components/lean/app/kit";
import { mono } from "@/components/lean/app/ui";
import { dollars } from "./LaunchSettings";

const U = 1_000_000;
const short = (v: number) => (v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `$${Math.round(v / 1_000)}k` : `$${Math.round(v)}`);
const head = "text-[15px] font-semibold text-[var(--text)]";
const card = `flex min-h-[72px] w-full items-center gap-3 rounded-[4px] border border-[var(--border)] bg-[var(--panel-bg)] px-4 py-3 text-left transition-colors hover:border-[var(--accent-text)] hover:bg-[var(--bg-elevated)] ${ring}`;

export interface LatestLaunch { market: string; symbol: string; mint: string | null; /** quote atoms in its liquidity now; null = not known */ liquidity: bigint | null; /** slots since it was launched; null = not known */ age: bigint | null }
export interface CreateStartProps { onPick: (t: TokenResult) => void; /** tokens that have a market already: not offered again */ hasMarket: (mint: string) => boolean; latest: LatestLaunch[] }

export const CreateStart: FC<CreateStartProps> = ({ onPick, hasMarket, latest }) => {
  const found = useSWR("qualifying-tokens", () => qualifyingTokens(), { revalidateOnFocus: false, dedupingInterval: 60_000 });
  const tokens = (found.data ?? []).filter((t) => !hasMarket(t.mint)).slice(0, 6), rules = RULES.devnet;
  return (
    <div data-testid="create-start" className="flex flex-col gap-8">
      <details data-testid="start-rules" className="-mt-2 text-[13px] text-[var(--text-secondary)]">
        <summary className="inline-flex min-h-10 cursor-pointer select-none items-center underline decoration-[var(--border-hover)] underline-offset-4 hover:text-[var(--text)]">Which tokens qualify?</summary>
        <ul className="mt-1 list-disc space-y-1.5 pl-4">
          <li>At least {dollars(rules.minLiquidityUsd)} in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora (DLMM pools do not count).</li>
          <li>At least {dollars(rules.minQuoteSideUsd)} of SOL or USDC on the other side of one pool.</li>
          <li>Trading for {rules.minAgeHours} hours or more.</li>
          <li>Pool price within {rules.maxDisagreement * 100}% of Jupiter&apos;s.</li>
          <li>Unverified tokens: nobody can mint more or freeze holders.</li>
        </ul>
      </details>
      {found.isLoading || tokens.length ? (
        <section data-testid="start-qualifying">
          <h2 className={head}>Ready for a market</h2>
          {found.isLoading ? (
            <div role="status" aria-label="Checking today's most traded tokens" className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <span key={i} className={`${card} pointer-events-none`}><span className="h-11 w-11 animate-pulse rounded-full bg-[var(--border)] motion-reduce:animate-none" /><span className="h-4 w-24 animate-pulse rounded-sm bg-[var(--border)] motion-reduce:animate-none" /></span>)}</div>
          ) : (
            <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {tokens.map((t) => (
                <li key={t.mint}>
                  <button type="button" data-testid={`start-token-${t.mint}`} onClick={() => onPick(t)} title={t.mint} className={card}>
                    <TokenIcon token={t} size={44} />
                    <span className="min-w-0 flex-1"><span className="block truncate text-[17px] font-semibold leading-6 text-[var(--text)]">{t.symbol}</span><span className="block truncate text-[12px] text-[var(--text-secondary)]">{t.name}</span></span>
                    {t.liquidityUsd === null ? null : <span className="shrink-0 text-right text-[11px] text-[var(--text-secondary)]"><span className="block text-[15px] font-medium tabular-nums text-[var(--text)]" style={mono}>{short(t.liquidityUsd)}</span>pools</span>}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}
      {latest.length ? (
        <section data-testid="start-latest">
          <h2 className={head}>Just launched</h2>
          <ul className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {latest.map((m) => (
              <li key={m.market}>
                <Link href={`/trade/${m.market}`} data-testid={`start-latest-${m.market}`} className={card}>
                  <TokenImg mint={m.mint} symbol={m.symbol} size={32} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-semibold text-[var(--text)]">{m.symbol}</span><span className="block truncate text-[12px] tabular-nums text-[var(--text-secondary)]">{[m.liquidity === null ? "" : dollars(Number(m.liquidity) / U), m.age === null ? "" : `${slotsToText(m.age)} ago`].filter(Boolean).join(" · ")}</span></span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
};
