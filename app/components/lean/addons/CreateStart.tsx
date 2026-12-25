"use client";

/**
 * Under the search box of /create, before a token is picked: tokens that can have a market now, what a creator puts in and gets back, what a token needs (the rule itself, from
 * lib/feeds/rules), and the latest markets. Everything here is optional reading: the search above works without any of it.
 */
import { FC, useEffect, useState } from "react";
import Link from "next/link";
import useSWR from "swr";
import { qualifyingTokens, type TokenResult } from "@/lib/feeds/client";
import { RULES } from "@/lib/feeds/rules";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY, MIN_BUFFER, TOKEN_LAUNCH_SOL, TOKEN_TERMS } from "@/lib/engine/addons/token-launch";
import { launchDials, leverageSteps } from "@/lib/engine/addons/token-launch/explain";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { slotsToText } from "@/lib/engine/slot-time";
import { TokenIcon } from "./TokenPicker";
import { TokenImg } from "@/components/lean/app/TokenImg";
import { box, cap, dollars } from "./LaunchSettings";

const U = 1_000_000;
const short = (v: number) => (v >= 1_000_000 ? `$${(v / 1_000_000).toFixed(1)}M` : v >= 1_000 ? `$${Math.round(v / 1_000)}k` : `$${Math.round(v)}`);

export interface LatestLaunch { market: string; symbol: string; mint: string | null; /** quote atoms in its liquidity now; null = not known */ liquidity: bigint | null; /** slots since it was launched; null = not known */ age: bigint | null }
export interface CreateStartProps { onPick: (t: TokenResult) => void; /** tokens that have a market already: not offered again */ hasMarket: (mint: string) => boolean; latest: LatestLaunch[]; split: FeeSplit | null }

export const CreateStart: FC<CreateStartProps> = ({ onPick, hasMarket, latest, split }) => {
  const found = useSWR("qualifying-tokens", () => qualifyingTokens(), { revalidateOnFocus: false, dedupingInterval: 60_000 });
  const tokens = (found.data ?? []).filter((t) => !hasMarket(t.mint)).slice(0, 6);
  const rules = RULES.devnet, steps = leverageSteps(launchDials()), top = steps[steps.length - 1]!;
  const share = split ? `${Number(10_000n - split.protocolBps - split.bufferBps) / 100}%` : null;
  return (
    <div data-testid="create-start" className="flex flex-col gap-4">
      {found.isLoading || tokens.length ? (
        <section className={box} data-testid="start-qualifying">
          <h2 className={cap}>Can have a market now</h2>
          {found.isLoading ? <p className="mt-3 text-[12px] text-[var(--text-secondary)]" role="status">Checking today&apos;s most traded tokens…</p> : (
            <ul className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {tokens.map((t) => (
                <li key={t.mint}>
                  <button type="button" data-testid={`start-token-${t.mint}`} onClick={() => onPick(t)} title={t.mint}
                    className="flex min-h-14 w-full items-center gap-3 rounded-[2px] border border-[var(--border)] px-3 py-2 text-left hover:border-[var(--accent)]/50">
                    <TokenIcon token={t} />
                    <span className="min-w-0 flex-1"><span className="block truncate text-[14px] font-medium text-[var(--text)]">{t.symbol}</span><span className="block truncate text-[11px] text-[var(--text-secondary)]">{t.name}</span></span>
                    <span className="shrink-0 text-right text-[11px] tabular-nums text-[var(--text-secondary)]">{t.liquidityUsd === null ? "" : `${short(t.liquidityUsd)} in pools`}<span className="block font-mono">{t.mint.slice(0, 4)}…{t.mint.slice(-4)}</span></span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      ) : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <section className={box} data-testid="start-earn">
          <h2 className={cap}>What you get</h2>
          <ul className="mt-3 space-y-2 text-[13px] text-[var(--text-secondary)]">
            <li><span className="text-[var(--text)]">The spread</span> traders pay, added to your liquidity. This is most of what a creator earns.</li>
            <li><span className="text-[var(--text)]">{share ?? "Most"} of the trading fees</span> ({Number(TOKEN_TERMS.tradeFeeBps) / 100}% when a position opens), paid to your wallet. A small part beside the spread.</li>
            <li>A market whose leverage starts at 2× and can rise to {Number(top.x100) / 100}× with {dollars(Number(top.from) / U)} of liquidity, and a link to share.</li>
            <li className="text-[var(--warning)]">You are the other side of every trade: when traders win, your liquidity pays.</li>
          </ul>
        </section>
        <section className={box} data-testid="start-needs">
          <h2 className={cap}>What you put in</h2>
          <ul className="mt-3 space-y-2 text-[13px] text-[var(--text-secondary)]">
            <li><span className="text-[var(--text)]">Liquidity</span>: your choice, {dollars(Number(DEFAULT_LIQUIDITY) / U)} to start with, less for a token with small pools. You can take it back while nobody has an open position.</li>
            <li><span className="text-[var(--text)]">Loss buffer</span>: at least {dollars(Number(MIN_BUFFER) / U)}, {dollars(Number(DEFAULT_BUFFER) / U)} to start with{split ? `; it can leave ${slotsToText(split.bufDelay > split.bufCooldown ? split.bufDelay : split.bufCooldown)} after you ask` : ""}.</li>
            <li><span className="text-[var(--text)]">SOL</span>: about {(TOKEN_LAUNCH_SOL / 1e9).toFixed(3)} for accounts and fees, a little more for a token nobody listed before.</li>
            <li>This is devnet: the USDC is test money and the launch page hands it out.</li>
          </ul>
        </section>
        <section className={box} data-testid="start-rules">
          <h2 className={cap}>Which tokens qualify</h2>
          <ul className="mt-3 list-disc space-y-1.5 pl-4 text-[13px] text-[var(--text-secondary)]">
            <li>At least {dollars(rules.minLiquidityUsd)} in pools against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora (DLMM pools do not count).</li>
            <li>At least {dollars(rules.minQuoteSideUsd)} of SOL or USDC on the other side of one pool.</li>
            <li>Trading for {rules.minAgeHours} hours or more.</li>
            <li>Pool price within {rules.maxDisagreement * 100}% of Jupiter&apos;s.</li>
            <li>Unverified tokens: nobody can mint more or freeze holders.</li>
          </ul>
        </section>
      </div>

      {latest.length ? (
        <section className={box} data-testid="start-latest">
          <h2 className={cap}>Latest markets</h2>
          <ul className="mt-2 divide-y divide-[var(--border-subtle)]">
            {latest.map((m) => (
              <li key={m.market}>
                <Link href={`/trade/${m.market}`} data-testid={`start-latest-${m.market}`} className="flex min-h-11 items-center gap-3 py-2 text-[13px] hover:text-[var(--accent)]">
                  <TokenImg mint={m.mint} symbol={m.symbol} size={24} />
                  <span className="min-w-0 flex-1 truncate text-[var(--text)]">{m.symbol}</span>
                  <span className="shrink-0 tabular-nums text-[12px] text-[var(--text-secondary)]">{m.liquidity === null ? "" : `${dollars(Number(m.liquidity) / U)} liquidity`}{m.age === null ? "" : ` · ${slotsToText(m.age)} ago`}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
};
