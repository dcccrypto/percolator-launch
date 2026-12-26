"use client";

/** The market that was just opened: which token it is, what the creator put in, what a trader can do there now and next, what the creator earns, a link to share, and what to do next. */
import { FC, useState, type ReactNode } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { parseMarket } from "@percolator/lean";
import { Button, ButtonLink } from "@/components/ui/Button";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { poolRoom } from "@/lib/engine/addons/views/limits";
import { readEnableChain } from "@/lib/engine/addons/views/enable";
import type { FeeSplit } from "@/lib/engine/addons/launcher/earnings";
import { CAP_SHARE_BPS, TOKEN_TERMS, type TokenChoices } from "@/lib/engine/addons/token-launch";
import { LEVERAGE_CHOICES, launchDials, leverageFor, leverageSteps } from "@/lib/engine/addons/token-launch/explain";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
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
export interface Launched { mint: string; symbol: string; token: TokenResult | null; choices: TokenChoices; /** false = a launch finished without the creator's own numbers at hand: only the chain says what the market got */ exact: boolean; /** most per side the token's own pools allow, dollars; null = not known */ oiCapUsd: number | null }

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
  // the market as the chain has it. Until it is read, what was just sent; nothing is made up for a launch whose numbers are not known here
  const at = creator ? new PublicKey(market) : null;
  const now = useSWR(creator ? ["launched-state", market, creator.toBase58()] : null, () => readEnableChain(ctx, at!, creator!), { revalidateOnFocus: false, /** the leverage climbs in the first minutes: looked at again until it is up */ refreshInterval: (d) => (d?.cfg && d.cfg.ceilX100 < leverageFor(d.lpEquity, d.cfg) ? LEAN_SLOW_POLL_MS : 0) }).data;
  const held = useSWR(creator ? ["launched-buffer", market] : null, () => ctx.conn.getAccountInfo(at!, "confirmed").then((i) => (i ? parseMarket(Buffer.from(i.data)).buffer : null)), { revalidateOnFocus: false }).data;
  const cfg = now?.cfg ?? null, sent = l.exact ? l.choices : null;
  const liquidity = now?.stage === "ready" ? now.lpEquity : sent?.lpAmount ?? null;
  const buffer = held ?? sent?.bufAmount ?? null, spreadBps = cfg?.spreadBps ?? sent?.spreadBps ?? null;
  const dials = cfg ?? (sent ? launchDials(sent.maxLevX100) : null);
  // in force now: the stored ceiling starts low and rises a step at a time as the market is traded, up to what the liquidity allows
  const target = dials && liquidity !== null ? leverageFor(liquidity, dials) : null;
  const stored = cfg ? cfg.ceilX100 : dials?.lLaunch ?? null;
  const leverage = target === null || stored === null ? null : stored < target ? stored : target;
  const next = dials && liquidity !== null ? leverageSteps(dials).find((s) => s.from > liquidity) : undefined;
  const capped = !!dials && dials.lev[2]! < LEVERAGE_CHOICES[LEVERAGE_CHOICES.length - 1]!;
  const levSub = leverage === null || target === null ? undefined : leverage < target ? `rises to ${lev(target)} as people trade` : next ? `${lev(next.x100)} possible from ${dollars(Number(next.from / U))} of liquidity` : capped ? "capped by your choice" : "the most there is";
  const room = liquidity === null ? null : Number(poolRoom(liquidity)) / 1e6;
  const side = room === null || l.oiCapUsd === null ? room : Math.min((l.oiCapUsd * Number(CAP_SHARE_BPS)) / 10_000, room);
  const share = split ? `${Number(10_000n - split.protocolBps - split.bufferBps) / 100}%` : null;
  const link = `${typeof window === "undefined" ? "" : window.location.origin}/trade/${market}`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  return (
    <div data-testid="launch-done" data-market={market} className="flex flex-col gap-4">
      <section className={box}>
        <div className="flex flex-wrap items-center gap-3">
          <TokenIcon token={l.token ?? { symbol: l.symbol }} size={48} />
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
          <Cell k="Your liquidity" testid="done-liquidity">{liquidity === null ? "…" : money(liquidity)}</Cell>
          <Cell k="Loss buffer" testid="done-buffer" sub={held === undefined || held === null ? "your deposit" : "in the market now"}>{buffer === null ? "…" : money(buffer)}</Cell>
          <Cell k="Traders can hold" testid="done-size">{side === null ? "…" : `${dollars(side)} a side`}</Cell>
          <Cell k="Leverage now" testid="done-leverage" sub={levSub}>{leverage === null ? "…" : lev(leverage)}</Cell>
          <Cell k="Spread" testid="done-spread" sub="paid on opening, into your liquidity">{spreadBps === null ? "…" : `${Number(spreadBps) / 100}%`}</Cell>
          <Cell k="Trading fee" testid="done-fee" sub={share ? `${share} of it is yours, see My markets` : "your share: see My markets"}>{Number(TOKEN_TERMS.tradeFeeBps) / 100}%</Cell>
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
