"use client";

/** /portfolio on the Lean engine: the account hub. Hash tabs: #overview, #positions, #history, #markets. */
import Link from "next/link";
import { Button, ButtonLink } from "@/components/ui/Button";
import { useLeanAccount, useLeanApp, useLeanMarkets } from "../LeanAppProvider";
import { AccountPanel, HistoryTable, LiquidationsTable, PositionsTable, StatusBadge, isCreator, useMarketNames, useOrderedMarkets } from "../shared";
import { DeploymentGate, Empty, Notice, PageShell, Panel, RETRYING_TEXT, Stat, StatGrid, ConnectPrompt, mono, shortKey, usd } from "../ui";
import { AccountStats, useHashTab } from "./LeanPortfolioParts";
import { feedUnchecked, listIncomplete } from "@/lib/engine/addons/views/read";
import { SeatsPanel } from "../../addons/SeatsPanel";
import { ClosedSeats } from "../../addons/ClosedSeats";
import { BufferStakes } from "../../addons/BufferPanel";
import { MarketNotes } from "../../addons/UserTokenNotes";

const TABS = [["overview", "Overview"], ["positions", "Positions"], ["history", "History"], ["markets", "My markets"]] as const;
type Tab = (typeof TABS)[number][0];
const KEYS = TABS.map((t) => t[0]);

function MyMarketsTab() {
  const a = useLeanAccount();
  const m = useOrderedMarkets();
  const mine = m.ordered.filter((it) => isCreator(it, a.wallet));
  return (
    <Panel title="Markets you launched" testid="lean-portfolio-markets" right={<ButtonLink href="/my-markets" size="sm" variant="secondary" data-testid="lean-portfolio-mymarkets-link">Manage</ButtonLink>} pad={false}>
      {!m.items ? <p className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">{m.error ? RETRYING_TEXT : "Loading…"}</p> : mine.length === 0 && (listIncomplete(m.items) || feedUnchecked(m.items, a.wallet?.toBase58())) ? (
        <p data-testid="lean-portfolio-markets-unread" className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">Your markets could not be loaded right now. It retries on its own.</p>
      ) : mine.length === 0 ? (
        <p data-testid="lean-portfolio-markets-empty" className="px-4 pb-4 text-[13px] text-[var(--text-secondary)]">You have not launched a market. <Link className="underline" href="/create">Launch one</Link>.</p>
      ) : mine.map((it) => (
        <div key={it.address.toBase58()} data-testid="lean-portfolio-market-row" data-market={it.address.toBase58()} className="flex items-center justify-between gap-3 border-t border-[var(--border)] px-4 py-3">
          <div className="min-w-0">
            <div className="truncate text-[14px] font-semibold text-[var(--text)]">{m.nameOf(it)}</div>
            <div className="text-[11px] text-[var(--text-dim)]" style={mono}>{shortKey(it.address)}</div>
            <MarketNotes it={it} />
          </div>
          <StatusBadge it={it} />
          <Link className="text-[12px] underline text-[var(--text-secondary)] hover:text-[var(--accent-text)]" href={`/trade/${it.address.toBase58()}`}>Trade</Link>
        </div>
      ))}
    </Panel>
  );
}

export default function LeanPortfolio() {
  const app = useLeanApp();
  const a = useLeanAccount();
  const names = useMarketNames(), markets = useLeanMarkets();
  const [tab, setTab] = useHashTab<Tab>(KEYS, "overview");
  const bySeat = !!app.adapter?.seatsOnly || !!markets.items?.some((x) => x.bySeat);
  const wallet = a.wallet?.toBase58() ?? null;
  const acctAddr = a.account?.address.toBase58() ?? null;
  return (
    <PageShell testid="lean-portfolio-page" eyebrow="ACCOUNT" title="Portfolio" subtitle="Your account, positions and markets.">
      <DeploymentGate error={app.error} ready={!!app.adapter}>
        {!wallet ? <ConnectPrompt what="see your portfolio" testid="lean-portfolio-connect" /> : (
          <>
            <div className="flex flex-wrap gap-1 rounded-sm border border-[var(--border)] bg-[var(--bg-elevated)] p-1 self-start" role="tablist" aria-label="Portfolio sections">
              {TABS.map(([k, label]) => (
                <button key={k} role="tab" aria-selected={tab === k} data-testid={`lean-portfolio-tab-${k}`} onClick={() => setTab(k)}
                  className={`rounded-sm px-3 py-1.5 text-[11px] font-medium uppercase tracking-[0.08em] ${tab === k ? "bg-[var(--accent)]/15 text-[var(--accent-text)]" : "text-[var(--text-secondary)] hover:text-[var(--text)]"}`}>{label}</button>
              ))}
            </div>
            {a.error && !a.account ? <Notice testid="lean-portfolio-error">Your balances could not be read just now. Trying again every few seconds.</Notice> : null}
            {tab === "overview" && (<>{bySeat ? <SeatsPanel /> : null}<ClosedSeats ctx={app.addons.ctx} wallet={a.wallet ?? null} items={markets.items ?? null} /><BufferStakes ctx={app.addons.ctx} wallet={a.wallet ?? null} nameOf={names} />{!bySeat || a.account ? <><AccountStats /><AccountPanel /></> : null}<PositionsTable /></>)}
            {tab === "positions" && <><ClosedSeats ctx={app.addons.ctx} wallet={a.wallet ?? null} items={markets.items ?? null} /><PositionsTable none="No open positions in the markets that are listed now." /></>}
            {tab === "history" && (
              <>
                <HistoryTable trader={wallet} names={names} testid="lean-portfolio-history" />
                {app.adapter?.seatsOnly ? null : acctAddr ? <LiquidationsTable portfolio={acctAddr} names={names} testid="lean-portfolio-liquidations" title="Your liquidations" /> : (
                  <Panel title="Your liquidations" testid="lean-portfolio-liquidations">
                    <p data-testid="lean-portfolio-liquidations-noacct" className="text-[13px] text-[var(--text-secondary)]">{a.account === undefined ? "Loading…" : "You have no trading account yet, so nothing can be liquidated. Deposit on the Overview tab to open one."}</p>
                  </Panel>
                )}
              </>
            )}
            {tab === "markets" && <MyMarketsTab />}
          </>
        )}
      </DeploymentGate>
    </PageShell>
  );
}
