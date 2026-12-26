"use client";

/** /my-markets on the Lean engine: the markets this wallet launched, with Enable trading where setup is unfinished. */
import { useState } from "react";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { stageLine } from "@/lib/engine/addons/views/enable";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { closedMarketsOf, feedUnchecked, listIncomplete, holdsLiquidity, type ClosedMarket, type MarketItem } from "@/lib/engine/addons/views/read";
import { EnableTradingBox } from "../../addons/MarketLimitsPanel";
import { MarketNotes } from "../../addons/UserTokenNotes";
import type { PublicKey } from "@solana/web3.js";
import { BufferPanel, BufferStakes } from "../../addons/BufferPanel";
import { LiquidityWithdrawPanel, LpResultLine } from "../../addons/LiquidityWithdrawPanel";
import { FeesToLiquidity } from "../../addons/FeesToLiquidity";
import { EarningsTotal, MarketEarnings, useClaim, useEarnings } from "../../addons/CreatorEarnings";
import type { MarketLimitsData } from "@/hooks/lean/addons/useMarketLimits";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { StatusBadge, isCreator, isLpAuth, openInterestNotional, useOrderedMarkets } from "../shared";
import { ActionStatus, ConnectPrompt, DeploymentGate, Empty, Notice, PageShell, Panel, Retrying, Stat, StatGrid, shortKey, usd } from "../ui";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";
import { MarketImg } from "../TokenImg";

/** what the withdraw panel needs from the page (null ctx = nothing to withdraw with yet) */
type Withdraw = { ctx: AddonsContext | null; lm: MarketLimitsData; busy: boolean };
const WithdrawPanel = ({ w, cfg, wallet }: { w: Withdraw; cfg: ClosedMarket["riskCfg"]; wallet: NonNullable<ReturnType<typeof useWalletCompat>["publicKey"]> }) =>
  w.ctx && cfg ? <LiquidityWithdrawPanel ctx={w.ctx} cfgAddress={cfg} wallet={wallet} busy={w.busy} status={w.lm.status} onWithdraw={w.lm.lpWithdraw} pressCount={w.lm.pressCount} results={w.lm.lpResults} onDismiss={w.lm.dismissLpResult} /> : null;

/** a market whose account is gone (closed): the network may still pay what the settlement accounts and the LP hold; the test run before sending says whether it does */
function ClosedMarketCard({ c, wallet, w, fees }: { c: ClosedMarket; wallet: NonNullable<ReturnType<typeof useWalletCompat>["publicKey"]>; w: Withdraw; fees?: React.ReactNode }) {
  const id = c.market.toBase58();
  return (
    <Panel testid={`lean-my-closed-${id}`}>
      <h3 className="text-[15px] font-medium text-[var(--text)]">Market {shortKey(id)}: {c.earlier ? "from before the markets moved" : "not found on the network"}</h3>
      <p className="mt-1 text-[12px] text-[var(--text-secondary)]">{c.earlier ? "It is not listed here any more. Your money in it is still yours: take it out here." : <>This market's account can no longer be found (it has probably been closed). The network may still pay out liquidity left in it; press Withdraw and the test run says whether it does.</>}</p>
      {fees}
      {c.lpAuth && c.lpAuth.equals(wallet) ? <WithdrawPanel w={w} cfg={c.riskCfg} wallet={wallet} /> : null}
      {w.ctx ? <BufferPanel ctx={w.ctx} wallet={wallet} market={c.market} disabled={w.busy} /> : null}
    </Panel>
  );
}

function MyMarketCard({ it, name, busy, wallet, onEnable, w, fees }: { /** the creator's fee panel of this market */ fees?: React.ReactNode; it: MarketItem; name: string; busy: boolean; wallet: ReturnType<typeof useWalletCompat>["publicKey"]; onEnable?: Parameters<typeof EnableTradingBox>[0]["onEnable"]; w?: Withdraw }) {
  const id = it.address.toBase58();
  const group = marketGroup(it);
  const needsEnable = !!it.trading && it.trading.stage !== "ready" && group !== "ended" && isCreator(it, wallet); // only the creator can enable (enable.ts); a market listed only because this wallet can withdraw from it gets the withdraw panel alone
  const oi = openInterestNotional(it);
  return (
    <Panel testid={`lean-my-market-${id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 data-testid={`lean-my-market-name-${id}`} className="flex items-center gap-2 text-[15px] font-medium text-[var(--text)]"><MarketImg it={it} size={24} />{name}</h3>
          <StatusBadge it={it} />
        </div>
        <div className="flex gap-2">
          <ButtonLink href={`/trade/${id}`} variant="glow" size="sm"><span data-testid={`lean-my-market-trade-${id}`}>Trade</span></ButtonLink>
          <ButtonLink href={`/analytics/${id}`} size="sm"><span data-testid={`lean-my-market-analytics-${id}`}>Analytics</span></ButtonLink>
        </div>
      </div>
      <MarketNotes it={it} />
      <div className="mt-3">
        <StatGrid cols={4}>
          <Stat label="Mark" value={tokenPxText(it.markPrice, tokensPer(it))} testid={`lean-my-market-mark-${id}`} />
          <Stat label="Open interest" value={oi == null ? "–" : usd(oi, 0)} testid={`lean-my-market-oi-${id}`} />
          <Stat label="Your position" value={it.position ? `${it.position.side} ${usd(it.position.notional, 0)}` : it.walletUnknown ? "unknown" : "none"} tone={it.position ? (it.position.side === "long" ? "long" : "short") : null} testid={`lean-my-market-position-${id}`} />
          <Stat label="Address" value={shortKey(id)} />
        </StatGrid>
      </div>
      {it.trading ? <p data-testid={`lean-my-market-stage-${id}`} className="mt-3 text-[12px] text-[var(--text-secondary)]">{stageLine(it.trading)}</p> : null}
      {fees}
      {w && wallet && holdsLiquidity(it) && isLpAuth(it, wallet) ? <WithdrawPanel w={w} cfg={it.riskCfg} wallet={wallet} /> : null}
      {w?.ctx && wallet ? <BufferPanel ctx={w.ctx} wallet={wallet} market={it.address} disabled={w.busy} /> : null}
      {needsEnable ? <EnableTradingBox item={it} id={id} busy={busy} connected={!!wallet} wallet={wallet} onEnable={onEnable} /> : null}
    </Panel>
  );
}

export default function LeanMyMarkets() {
  const app = useLeanApp();
  const w = useWalletCompat();
  const m = useOrderedMarkets();
  const lm = useLeanMarkets();
  const accountBusy = useLeanAccount().actions.busy !== null;
  const busy = lm.busy !== null || accountBusy;
  const [showEnded, setShowEnded] = useState(false);
  const wallet = w.publicKey ?? null;
  // every market whose liquidity accounts this wallet can withdraw from is listed, whatever the launcher's verified flag says (that flag only decides what others are offered to trade)
  const mine = m.ordered.filter((it) => isCreator(it, wallet) || isLpAuth(it, wallet));
  const partial = listIncomplete(m.items) || feedUnchecked(m.items, wallet?.toBase58());
  const closedMine = wallet ? closedMarketsOf(m.items).filter((c) => (!!c.creator && c.creator.equals(wallet)) || (!!c.lpAuth && c.lpAuth.equals(wallet))) : [];
  const active = mine.filter((it) => marketGroup(it) !== "ended");
  // an ended market that still holds money in any of its three accounts is always listed (never behind the toggle); only empty ones are folded
  const endedAll = mine.filter((it) => marketGroup(it) === "ended");
  const holding = endedAll.filter(holdsLiquidity);
  const ended = endedAll.filter((it) => !holdsLiquidity(it));
  const closedHolding = closedMine.filter((c) => c.holds), closedEmpty = closedMine.filter((c) => !c.holds);
  const wd: Withdraw = { ctx: app.addons.ctx, lm, busy };
  // fees of the markets this wallet launched: an ended market can still hold some
  const earnings = useEarnings(app.addons.ctx, [...mine.flatMap((it) => (isCreator(it, wallet) && it.record ? [it.record] : [])), ...closedMine.flatMap((c) => (c.record ? [c.record] : []))]);
  const claiming = useClaim(app.addons.ctx, wallet, (fresh) => (fresh ? earnings.mutate((old) => new Map([...(old ?? []), ...fresh]), { revalidate: false }) : earnings.mutate()));
  const earned = [...(earnings.data?.values() ?? [])].filter((e) => !!wallet && e.creator.equals(wallet));
  const feesOf = (market: PublicKey, open = false) => { const e = earned.find((x) => x.market.equals(market)); return (
    <MarketEarnings e={e} c={claiming} disabled={busy}>
      {open && e && wallet && app.addons.ctx ? <FeesToLiquidity key={wallet.toBase58()} ctx={app.addons.ctx} wallet={wallet} e={e} disabled={busy || claiming.busy !== null} after={() => earnings.mutate()} /> : null}
    </MarketEarnings>); };
  // into the liquidity only where there is some that this wallet can take out again
  const fees = (it: MarketItem) => feesOf(it.address, marketGroup(it) !== "ended" && it.trading?.stage === "ready" && isLpAuth(it, wallet));
  // a card shows the wallet's buffer in its own market; the others come below
  const carded = new Set([...active, ...holding, ...(showEnded ? ended : [])].map((it) => it.address.toBase58()).concat(closedHolding.map((c) => c.market.toBase58())));
  // the answer of a press stays until dismissed, also when the market it was about is no longer listed (its last atoms are out)
  const panelCfgs = new Set<string>(!wallet ? [] : [...active, ...holding].filter((it) => holdsLiquidity(it) && isLpAuth(it, wallet)).map((it) => it.riskCfg!.toBase58()).concat(closedHolding.filter((c) => c.riskCfg && c.lpAuth && c.lpAuth.equals(wallet!)).map((c) => c.riskCfg!.toBase58())));
  const orphans = lm.lpResults.filter((r) => !panelCfgs.has(r.cfg));
  const resultName = (cfg: string): string => { const it = (m.items ?? []).find((x) => x.riskCfg?.toBase58() === cfg); return it ? m.nameOf(it) : `Market ${shortKey(cfg)}`; };
  const loading = !m.items && !m.error && !m.addonsError;
  const onEnable = lm.enableTrading ? (...a: Parameters<NonNullable<typeof lm.enableTrading>>) => void lm.enableTrading!(...a) : undefined;

  return (
    <PageShell testid="lean-my-markets-page" eyebrow="CREATOR" title={<><span className="font-normal">My </span>Markets</>} subtitle="Markets you launched."
      actions={<ButtonLink href="/create" variant="glow" size="sm">+ Launch market</ButtonLink>}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!wallet ? <ConnectPrompt what="see the markets you launched" testid="lean-my-markets-connect" /> : (
          <>
            <ActionStatus status={lm.status} error={lm.actionError} testid="lean-my-markets-status" />
            {orphans.length > 0 ? <div data-testid="lean-my-markets-results">{orphans.map((r) => <LpResultLine key={r.id} r={r} label={resultName(r.cfg)} onDismiss={lm.dismissLpResult} />)}</div> : null}
            {(m.error || m.addonsError) && !m.items ? <Retrying error={(m.error ?? m.addonsError)!} testid="lean-my-markets-error" /> : null}
            {loading ? (
              <div data-testid="lean-my-markets-loading" className="space-y-2">{[0, 1].map((i) => <div key={i} className="h-[120px] animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />)}</div>
            ) : m.items && mine.length === 0 && closedMine.length === 0 && partial ? (
              <Notice tone="warn" testid="lean-my-markets-incomplete">Could not load your markets. This is a problem reading the network, not a sign that you have none. It retries on its own.</Notice>
            ) : m.items && mine.length === 0 && closedMine.length === 0 ? (
              <Empty testid="lean-my-markets-empty" title="You have not launched a market yet">
                <Link className="underline" href="/create">Launch a market</Link>
              </Empty>
            ) : m.items ? (
              <div data-testid="lean-my-markets-list" className="flex flex-col gap-3">
                {partial ? <Notice tone="warn" testid="lean-my-markets-incomplete">Part of your list could not be loaded, so it may be incomplete. It retries on its own.</Notice> : null}
                <EarningsTotal list={earned} c={claiming} disabled={busy} />
                {earnings.error && !earnings.data ? <Notice tone="warn" testid="earnings-error">Your fees could not be read. It retries on its own.</Notice> : null}
                {active.length === 0 ? <Notice testid="lean-my-markets-none-active">None of your markets is active.</Notice> : null}
                {active.map((it) => <MyMarketCard key={it.address.toBase58()} it={it} name={m.nameOf(it)} busy={busy} wallet={wallet} onEnable={onEnable} w={wd} fees={fees(it)} />)}
                {holding.map((it) => <MyMarketCard key={it.address.toBase58()} it={it} name={m.nameOf(it)} busy={busy} wallet={wallet} w={wd} fees={fees(it)} />)}
                {closedHolding.map((c) => <ClosedMarketCard key={c.market.toBase58()} c={c} wallet={wallet} w={wd} fees={feesOf(c.market)} />)}
              </div>
            ) : null}
            {m.items ? <BufferStakes ctx={app.addons.ctx} wallet={wallet} nameOf={(k) => `Market ${shortKey(k)}`} except={carded} /> : null}
            {ended.length + closedEmpty.length > 0 ? (
              <div data-testid="lean-my-markets-ended">
                <button data-testid="lean-my-markets-ended-toggle" aria-expanded={showEnded} onClick={() => setShowEnded((v) => !v)}
                  className="text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--text-secondary)] hover:text-[var(--text)]">
                  {showEnded ? "Hide" : "Show"} ended markets ({ended.length + closedEmpty.length})
                </button>
                {showEnded ? <div className="mt-3 flex flex-col gap-3">{ended.map((it) => <MyMarketCard key={it.address.toBase58()} it={it} name={m.nameOf(it)} busy={busy} wallet={wallet} w={wd} fees={fees(it)} />)}{closedEmpty.map((c) => <p key={c.market.toBase58()} data-testid={`lean-my-closed-empty-${c.market.toBase58()}`} className="text-[12px] text-[var(--text-secondary)]">Market {shortKey(c.market.toBase58())}: {c.earlier ? "from before the markets moved" : "not found on the network (probably closed)"}; nothing is left in its accounts.</p>)}</div> : null}
              </div>
            ) : null}
          </>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
