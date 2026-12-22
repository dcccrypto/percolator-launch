"use client";

/** /my-markets on the Lean engine: the markets this wallet launched, with Enable trading where setup is unfinished. */
import { useState } from "react";
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { stageLine, LP_DEPOSIT_PAUSED, LP_DEPOSIT_PAUSED_LINE } from "@/lib/engine/addons/views/enable";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { closedMarketsOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { EnableTradingBox } from "../../addons/MarketLimitsPanel";
import { LiquidityWithdrawPanel, type LiquidityPanelProps } from "../../addons/LiquidityWithdrawPanel";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { StatusBadge, isCreator, openInterestNotional, useOrderedMarkets } from "../shared";
import { ActionStatus, ConnectPrompt, DeploymentGate, Empty, Notice, PageShell, Panel, Stat, StatGrid, price, shortKey, usd } from "../ui";

function MyMarketCard({ it, name, busy, wallet, onEnable, ctx, onWithdraw }: { it: MarketItem; name: string; busy: boolean; wallet: ReturnType<typeof useWalletCompat>["publicKey"]; onEnable?: Parameters<typeof EnableTradingBox>[0]["onEnable"]; ctx?: AddonsContext | null; onWithdraw?: LiquidityPanelProps["onWithdraw"] }) {
  const id = it.address.toBase58();
  const group = marketGroup(it);
  const needsEnable = !!it.trading && it.trading.stage !== "ready" && group !== "ended";
  const oi = openInterestNotional(it);
  return (
    <Panel testid={`lean-my-market-${id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-3">
          <h3 data-testid={`lean-my-market-name-${id}`} className="text-[15px] font-medium text-[var(--text)]">{name}</h3>
          <StatusBadge it={it} />
        </div>
        <div className="flex gap-2">
          <ButtonLink href={`/trade/${id}`} variant="glow" size="sm"><span data-testid={`lean-my-market-trade-${id}`}>Trade</span></ButtonLink>
          <ButtonLink href={`/analytics/${id}`} size="sm"><span data-testid={`lean-my-market-analytics-${id}`}>Analytics</span></ButtonLink>
        </div>
      </div>
      <div className="mt-3">
        <StatGrid cols={4}>
          <Stat label="Mark" value={price(it.markPrice)} testid={`lean-my-market-mark-${id}`} />
          <Stat label="Open interest" value={oi == null ? "–" : usd(oi, 0)} testid={`lean-my-market-oi-${id}`} />
          <Stat label="Your position" value={it.position ? `${it.position.side} ${usd(it.position.notional, 0)}` : it.walletUnknown ? "unknown" : "none"} tone={it.position ? (it.position.side === "long" ? "long" : "short") : null} testid={`lean-my-market-position-${id}`} />
          <Stat label="Address" value={shortKey(id)} />
        </StatGrid>
      </div>
      {it.trading ? <p data-testid={`lean-my-market-stage-${id}`} className="mt-3 text-[12px] text-[var(--text-secondary)]">{stageLine(it.trading)}</p> : null}
      {ctx && onWithdraw && wallet && it.riskCfg && it.trading?.lpAuth?.equals(wallet) ? <LiquidityWithdrawPanel ctx={ctx} item={it} wallet={wallet} busy={busy} onWithdraw={onWithdraw} /> : null}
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
  const [endedChoice, setEndedChoice] = useState<boolean | null>(null); // null = the page decides: open when an ended market still holds this wallet's liquidity (that is when people withdraw)
  const wallet = w.publicKey ?? null;
  const mine = m.ordered.filter((it) => isCreator(it, wallet));
  const closedMine = wallet ? closedMarketsOf(m.items).filter((c) => !!c.creator && c.creator.equals(wallet)) : [];
  const active = mine.filter((it) => marketGroup(it) !== "ended");
  const ended = mine.filter((it) => marketGroup(it) === "ended");
  const showEnded = endedChoice ?? ended.some((it) => !!wallet && !!it.riskCfg && !!it.trading && it.trading.lpEquity > 0n && !!it.trading.lpAuth?.equals(wallet));
  const loading = !m.items && !m.error && !m.addonsError;
  const onEnable = lm.enableTrading ? (a: Parameters<NonNullable<typeof lm.enableTrading>>[0]) => void lm.enableTrading!(a) : undefined;

  return (
    <PageShell testid="lean-my-markets-page" eyebrow="CREATOR" title={<><span className="font-normal">My </span>Markets</>} subtitle={LP_DEPOSIT_PAUSED ? "Markets you launched. A market cannot be traded until trading is enabled on it, and enabling is paused for now." : "Markets you launched. A market cannot be traded until you enable trading on it."}
      actions={<ButtonLink href="/create" variant="glow" size="sm">+ Launch market</ButtonLink>}>
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!wallet ? <ConnectPrompt what="see the markets you launched" testid="lean-my-markets-connect" /> : (
          <>
            <ActionStatus status={lm.status} error={lm.actionError} testid="lean-my-markets-status" />
            {LP_DEPOSIT_PAUSED && mine.some((x) => !!x.trading && x.trading.lpEquity > 0n) ? <Notice testid="lean-my-markets-liquidity-paused">{LP_DEPOSIT_PAUSED_LINE}</Notice> : null}
            {closedMine.length > 0 ? <Notice testid="lean-my-markets-closed">{closedMine.length === 1 ? "A market you launched has been closed and removed from the network" : `${closedMine.length} markets you launched have been closed and removed from the network`} ({closedMine.map((c) => shortKey(c.market)).join(", ")}). The network still accepts a withdrawal of liquidity left in a closed market, but this app does not offer it yet.</Notice> : null}
            {(m.error || m.addonsError) && !m.items ? <Notice tone="error" testid="lean-my-markets-error">{m.error ?? m.addonsError} It retries on its own.</Notice> : null}
            {loading ? (
              <div data-testid="lean-my-markets-loading" className="space-y-2">{[0, 1].map((i) => <div key={i} className="h-[120px] animate-pulse rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]" />)}</div>
            ) : m.items && mine.length === 0 && closedMine.length === 0 ? (
              <Empty testid="lean-my-markets-empty" title="You have not launched a market yet">
                <Link className="underline" href="/create">Launch a market</Link>
              </Empty>
            ) : m.items ? (
              <div data-testid="lean-my-markets-list" className="flex flex-col gap-3">
                {active.length === 0 ? <Notice testid="lean-my-markets-none-active">None of your markets is active.</Notice> : null}
                {active.map((it) => <MyMarketCard key={it.address.toBase58()} it={it} name={m.nameOf(it)} busy={busy} wallet={wallet} onEnable={onEnable} ctx={app.addons.ctx} onWithdraw={lm.lpWithdraw} />)}
              </div>
            ) : null}
            {ended.length > 0 ? (
              <div data-testid="lean-my-markets-ended">
                <button data-testid="lean-my-markets-ended-toggle" aria-expanded={showEnded} onClick={() => setEndedChoice(!showEnded)}
                  className="text-[11px] font-medium uppercase tracking-[0.12em] text-[var(--text-secondary)] hover:text-[var(--text)]">
                  {showEnded ? "Hide" : "Show"} ended markets ({ended.length})
                </button>
                {showEnded ? <div className="mt-3 flex flex-col gap-3">{ended.map((it) => <MyMarketCard key={it.address.toBase58()} it={it} name={m.nameOf(it)} busy={busy} wallet={wallet} ctx={app.addons.ctx} onWithdraw={lm.lpWithdraw} />)}</div> : null}
              </div>
            ) : null}
          </>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
