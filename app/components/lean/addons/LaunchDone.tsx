"use client";

/** The market that was just opened: which token it is, what the creator put in, what a trader can do there now and next, what the creator earns, a link to share, and what to do next. */
import { FC, useState, type ReactNode } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { Button, ButtonLink } from "@/components/ui/Button";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { CAP_SHARE_BPS, TOKEN_TERMS, type TokenChoices } from "@/lib/engine/addons/token-launch";
import { launchDials, leverageFor, leverageSteps } from "@/lib/engine/addons/token-launch/explain";
import { formatUnits } from "@/lib/engine/units";
import { shortMint, type TokenResult } from "@/lib/feeds/client";
import { explorerAddr } from "@/components/lean/app/ui";
import { MintChip, TokenIcon } from "./TokenPicker";
import { box, cap, dollars } from "./LaunchSettings";

const U = 1_000_000n;
const money = (a: bigint) => `$${Number(formatUnits(a, 6, 2)).toLocaleString("en-US")}`;
const lev = (x100: bigint) => `${Number(x100) / 100}×`;
const small = "min-h-8 rounded-[2px] border border-[var(--border)] px-2 text-[12px]";

/** what was sent: the token as picked (or only its name, for a launch finished later) and the creator's choices */
export interface Launched { mint: string; symbol: string; token: TokenResult | null; choices: TokenChoices; /** most per side the token's own pools allow, dollars; null = not known */ oiCapUsd: number | null }

const Cell: FC<{ k: string; testid: string; children: ReactNode; sub?: ReactNode }> = ({ k, testid, children, sub }) => (
  <div data-testid={testid} className="min-w-0 rounded-[2px] border border-[var(--border)] p-3">
    <dt className="text-[10px] uppercase tracking-[0.12em] text-[var(--text-secondary)]">{k}</dt>
    <dd className="mt-1 text-[16px] tabular-nums text-[var(--text)]">{children}</dd>
    {sub ? <dd className="mt-0.5 text-[11px] text-[var(--text-secondary)]">{sub}</dd> : null}
  </div>
);

const Copy: FC<{ text: string; label: string; testid: string; className?: string; children?: ReactNode }> = ({ text, label, testid, className = small, children = "Copy" }) => {
  const [done, setDone] = useState(false);
  return <button type="button" data-testid={testid} aria-label={label} className={className} onClick={() => void navigator.clipboard?.writeText(text).then(() => setDone(true), () => {})}>{done ? "Copied" : children}</button>;
};

export interface LaunchDoneProps { ctx: AddonsContext; market: string; creator: PublicKey | null; launched: Launched; split: FeeSplit | null; onAgain: () => void }

export const LaunchDone: FC<LaunchDoneProps> = ({ ctx, market, creator, launched: l, split, onAgain }) => {
  // what is in the market now, from the chain; until it is read, what was just sent
  const now = useSWR(creator ? ["launched-state", market, creator.toBase58()] : null, () => readEnableChain(ctx, new PublicKey(market), creator!), { revalidateOnFocus: false }).data;
  const liquidity = now?.stage === "ready" ? now.lpEquity : l.choices.lpAmount;
  const dials = launchDials(l.choices.maxLevX100), leverage = leverageFor(liquidity, dials), next = leverageSteps(dials).find((s) => s.from > liquidity);
  const side = l.oiCapUsd === null ? Number(poolRoom(liquidity)) / 1e6 : Math.min((l.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000, Number(poolRoom(liquidity)) / 1e6);
  const share = split ? `${Number(10_000n - split.protocolBps - split.bufferBps) / 100}%` : null;
  const link = `${typeof window === "undefined" ? "" : window.location.origin}/trade/${market}`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <div data-testid="launch-done" data-market={market} className="flex flex-col gap-4">
      <section className={box}>
        <div className="flex flex-wrap items-center gap-3">
          <TokenIcon token={l.token ?? { icon: null, symbol: l.symbol }} size={48} />
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-[0.16em] text-[var(--long)]">✓ Open for trading</p>
            <h2 className="truncate text-[22px] font-medium text-[var(--text)]" style={{ fontFamily: "var(--font-display)" }}>Your {l.symbol} market is open</h2>
            {l.token?.name ? <p className="truncate text-[13px] text-[var(--text-secondary)]">{l.token.name}</p> : null}
          </div>
          <ButtonLink href={`/trade/${market}`} variant="primary" className="ml-auto"><span data-testid="launch-trade">Trade it</span></ButtonLink>
        </div>
        <dl className="mt-4 space-y-2 text-[12px] text-[var(--text-secondary)]">
          <div data-testid="done-mint" className="flex flex-wrap items-center justify-between gap-2"><dt>Token mint</dt><dd><MintChip mint={l.mint} /></dd></div>
          <div data-testid="done-market" className="flex flex-wrap items-center justify-between gap-2"><dt>Market address</dt>
            <dd className="inline-flex items-center gap-1.5"><span className="font-mono" title={market}>{shortMint(market)}</span><Copy text={market} label={`Copy the market address ${market}`} testid="done-market-copy" /><a className="underline" href={explorerAddr(market)} target="_blank" rel="noopener noreferrer">Explorer</a></dd></div>
        </dl>
      </section>

      <section className={box}>
        <h3 className={cap}>Your market now</h3>
        <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <Cell k="Your liquidity" testid="done-liquidity">{money(liquidity)}</Cell>
          <Cell k="Loss buffer" testid="done-buffer" sub="your deposit">{money(l.choices.bufAmount)}</Cell>
          <Cell k="Traders can hold" testid="done-size">{dollars(side)} a side</Cell>
          <Cell k="Highest leverage" testid="done-leverage" sub={next ? `${lev(next.x100)} from ${dollars(Number(next.from / U))} of liquidity` : l.choices.maxLevX100 !== undefined ? "capped by your choice" : "the most there is"}>{lev(leverage)}</Cell>
          <Cell k="Spread" testid="done-spread" sub="paid on opening, into your liquidity">{Number(l.choices.spreadBps) / 100}%</Cell>
          <Cell k="Trading fee" testid="done-fee" sub={share ? `${share} of it is yours, claim on My markets` : "your share: claim on My markets"}>{Number(TOKEN_TERMS.tradeFeeBps) / 100}%</Cell>
        </dl>
      </section>

      <section className={box}>
        <h3 className={cap}>Bring traders</h3>
        <p className="mt-2 text-[12px] text-[var(--text-secondary)]">You earn when people trade it. Send them this link.</p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input data-testid="done-link" readOnly aria-label="Link to your market" value={link} onFocus={(e) => e.currentTarget.select()} className="min-h-10 min-w-0 flex-1 rounded-[2px] border border-[var(--border)] bg-[var(--bg-elevated)] px-3 text-[12px] text-[var(--text)]" />
          <Copy text={link} label="Copy the link to your market" testid="done-link-copy" className="min-h-10 rounded-[2px] border border-[var(--accent)]/50 px-3 text-[12px] text-[var(--text)]">Copy link</Copy>
          {canShare ? <button type="button" data-testid="done-share" className="min-h-10 rounded-[2px] border border-[var(--border)] px-3 text-[12px] text-[var(--text)]" onClick={() => void navigator.share({ title: `${l.symbol} market on Percolator`, url: link }).catch(() => {})}>Share</button> : null}
        </div>
      </section>

      <div className="flex flex-wrap gap-2">
        <ButtonLink href="/my-markets" variant="secondary"><span data-testid="done-my-markets">My markets: fees and liquidity</span></ButtonLink>
        <Button variant="secondary" data-testid="launch-again" onClick={onAgain}>Launch another</Button>
      </div>
    </div>
  );
};
