"use client";

/** The market that was just opened: which token it is, what the creator put in, what a trader can do there now and next, what the creator earns, a link to share, and what to do next. */
import { FC, useState, type ReactNode } from "react";
import useSWR from "swr";
import { PublicKey } from "@solana/web3.js";
import { parseMarket } from "@percolator/lean";
import { Button, ButtonLink, Card, Fact, Facts, IconButton, StatusWord, TextField, buttonCls } from "@/components/lean/kit";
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
import { yourPart } from "./fee-words";
import { dollars } from "./LaunchSettings";

const U = 1_000_000n;
const money = (a: bigint) => `$${Number(formatUnits(a, 6, 2)).toLocaleString("en-US")}`;
const lev = (x100: bigint) => `${Number(x100) / 100}×`;

/** what the price servers let a new devnet market hold at once, a side (keeper, lean/price/room.ts DEVNET_LEAST_USD); the rest comes by a tenth of the target an hour */
const ROOM_AT_ONCE_USD = 200;

/** what was sent: the token as picked (or only its name, for a launch finished later) and the creator's choices */
export interface Launched { mint: string; symbol: string; token: TokenResult | null; choices: TokenChoices; /** false = a launch finished without the creator's own numbers at hand: only the chain says what the market got */ exact: boolean; /** most per side the token's own pools allow, dollars; null = not known */ oiCapUsd: number | null; /** ... and the test floor decided it */ testOnly?: boolean }

/** one fact, with the testid on the whole line: the figure and what is said under it */
const Line: FC<{ k: string; testid: string; children: ReactNode; sub?: ReactNode }> = ({ k, testid, children, sub }) => (
  <div data-testid={testid} className="min-w-0"><Fact label={k}>{children}</Fact>{sub ? <p className="text-right text-label text-soft">{sub}</p> : null}</div>
);

const useCopy = (text: string): [boolean, () => void] => {
  const [done, setDone] = useState(false);
  return [done, () => void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 2_000); }, () => {})];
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
  const link = `${typeof window === "undefined" ? "" : window.location.origin}/trade/${market}`;
  const canShare = typeof navigator !== "undefined" && typeof navigator.share === "function";
  const [linkCopied, copyLink] = useCopy(link), [marketCopied, copyMarket] = useCopy(market);
  const post = `https://x.com/intent/post?text=${encodeURIComponent(`My ${l.symbol} market is open on Percolator (devnet, test money)`)}&url=${encodeURIComponent(link)}`;
  return (
    <div data-testid="launch-done" data-market={market} className="flex flex-col gap-1">
      <Card pad>
        <div className="flex items-center gap-3">
          <TokenIcon token={l.token ?? { symbol: l.symbol }} size={40} />
          <div className="min-w-0">
            <h2 className="truncate font-display text-title font-medium text-ink">Your {l.symbol} market is open</h2>
            <p className="flex min-w-0 items-center gap-2"><StatusWord>Open for trading</StatusWord>{l.token?.name ? <span className="truncate text-soft">{l.token.name}</span> : null}</p>
          </div>
        </div>
        <ButtonLink href={`/trade/${market}`} kind="act" size="l" full className="mt-3"><span data-testid="launch-trade">Trade it</span></ButtonLink>
        <h3 className="mb-1 mt-4 text-lead font-semibold text-ink">Share it</h3>
        <p className="mb-2 text-soft">You earn when people trade it.</p>
        <TextField testid="done-link" readOnly aria-label="Link to your market" value={link} onChange={() => {}} onFocus={(e) => e.currentTarget.select()} />
        <div className="mt-2 grid auto-cols-fr grid-flow-col gap-2">
          <Button size="l" full data-testid="done-link-copy" aria-label="Copy the link to your market" onClick={copyLink}>{linkCopied ? "Copied" : "Copy link"}</Button>
          <a data-k="button" data-testid="done-share-x" className={buttonCls("plain", "l", true)} href={post} target="_blank" rel="noopener noreferrer">Post on X</a>
          {canShare ? <Button size="l" full data-testid="done-share" onClick={() => void navigator.share({ title: `${l.symbol} market on Percolator`, url: link }).catch(() => {})}>Share</Button> : null}
        </div>
      </Card>

      <Card title="Your market now" pad>
        <Facts>
          <Line k="Your liquidity" testid="done-liquidity">{liquidity === null ? "…" : money(liquidity)}</Line>
          <Line k="Loss buffer" testid="done-buffer" sub={held === undefined || held === null ? "your deposit" : "in the market now"}>{buffer === null ? "…" : money(buffer)}</Line>
          <Line k="Traders can hold" testid="done-size" sub={l.testOnly && side !== room ? "test only" : side !== null && side > ROOM_AT_ONCE_USD ? `starts at $${ROOM_AT_ONCE_USD}, a tenth more each hour` : undefined}>{side === null ? "…" : `${dollars(side)} a side`}</Line>
          <Line k="Leverage now" testid="done-leverage" sub={levSub}>{leverage === null ? "…" : lev(leverage)}</Line>
          <Line k="Spread" testid="done-spread" sub="paid on opening, into your liquidity">{spreadBps === null ? "…" : `${Number(spreadBps) / 100}%`}</Line>
          <Line k="Trading fee" testid="done-fee" sub={split ? `${yourPart(split)}, see My markets` : "your share: see My markets"}>{Number(TOKEN_TERMS.tradeFeeBps) / 100}%</Line>
        </Facts>
        <dl className="mt-3 border-t border-line pt-2 text-soft">
          <div data-testid="done-mint" className="flex flex-wrap items-center justify-between gap-2"><dt>Token mint</dt><dd><MintChip mint={l.mint} /></dd></div>
          <div data-testid="done-market" className="flex flex-wrap items-center justify-between gap-2"><dt>Market address</dt>
            <dd className="inline-flex items-center gap-1.5"><span className="fig" title={market}>{shortMint(market)}</span><IconButton icon={marketCopied ? "check" : "copy"} label={`Copy the market address ${market}`} data-testid="done-market-copy" onClick={copyMarket} /><a className="underline" href={explorerAddr(market)} target="_blank" rel="noopener noreferrer">Explorer</a></dd></div>
        </dl>
      </Card>

      <div className="flex flex-wrap gap-2 pt-1">
        <ButtonLink href="/my-markets"><span data-testid="done-my-markets">My markets: fees and liquidity</span></ButtonLink>
        <Button data-testid="launch-again" onClick={onAgain}>Launch another</Button>
      </div>
    </div>
  );
};
