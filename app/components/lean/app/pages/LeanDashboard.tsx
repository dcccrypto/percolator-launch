"use client";

/** /dashboard on the Lean engine: a compact trader dashboard */
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/Button";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { HistoryTable, MarketHeaderRow, MarketRow, PositionsTable, useMarketNames, useOrderedMarkets } from "../shared";
import { ConnectPrompt, DeploymentGate, LookNote, Panel, PageShell, RETRYING_TEXT } from "../ui";
import { AccountStats } from "./LeanPortfolioParts";

export default function LeanDashboard() {
  const app = useLeanApp();
  const a = useLeanAccount();
  const m = useOrderedMarkets(true);
  const names = useMarketNames();
  const live = m.ordered.filter((it) => marketGroup(it) === "live").slice(0, 5);
  const wallet = a.wallet?.toBase58() ?? null;
  return (
    <PageShell testid="lean-dashboard-page" eyebrow="OVERVIEW" title="Dashboard" subtitle="Your account at a glance."
      actions={<>
        <ButtonLink href="/trade" size="sm" variant="glow" data-testid="lean-dashboard-link-trade">Trade</ButtonLink>
        <ButtonLink href="/faucet" size="sm" variant="secondary" data-testid="lean-dashboard-link-faucet">Faucet</ButtonLink>
      </>}>
      <DeploymentGate error={m.isEarly && !wallet ? null : app.error} ready={!!app.adapter || (m.isEarly && !wallet)}>
        {!wallet ? <ConnectPrompt what="see your dashboard" testid="lean-dashboard-connect" /> : (
          <>
            <AccountStats testid="lean-dashboard-stats" all />
            <PositionsTable testid="lean-dashboard-positions" />
            <HistoryTable trader={wallet} names={names} limit={10} title="Last 10 trades" testid="lean-dashboard-history" />
          </>
        )}
        <Panel title="Top markets" testid="lean-dashboard-markets" pad={false} right={<Link className="text-[11px] underline text-[var(--text-secondary)]" href="/markets">All markets</Link>}>
          <LookNote m={m} />
          {!m.items ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">{m.error || m.addonsError ? RETRYING_TEXT : "Loading…"}</p> : live.length === 0 ? (
            <p data-testid="lean-dashboard-markets-empty" className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">No market is trading right now.</p>
          ) : (<><MarketHeaderRow compact />{live.map((it) => <MarketRow key={it.address.toBase58()} it={it} name={m.nameOf(it)} compact />)}</>)}
        </Panel>
      </DeploymentGate>
    </PageShell>
  );
}
