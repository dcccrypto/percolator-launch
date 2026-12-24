"use client";

/** small pieces shared by LeanPortfolio and LeanDashboard: hash tabs and the account summary stats */
import { useCallback, useEffect, useState, type FC } from "react";
import { Panel, Stat, StatGrid, usd } from "../ui";
import { ACCOUNT_EQUITY_HINT, ACCOUNT_EQUITY_LABEL } from "@/lib/engine/leg-health-copy";
import { pnlText, pnlTone, usePositions } from "../shared";

export function useHashTab<T extends string>(keys: readonly T[], fallback: T): [T, (k: T) => void] {
  const [tab, setTab] = useState<T>(fallback);
  useEffect(() => {
    const read = () => { const h = window.location.hash.replace("#", "") as T; setTab(keys.includes(h) ? h : fallback); };
    read();
    window.addEventListener("hashchange", read);
    return () => window.removeEventListener("hashchange", read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const set = useCallback((k: T) => { setTab(k); window.history.replaceState(null, "", `#${k}`); }, []);
  return [tab, set];
}

export const AccountStats: FC<{ testid?: string }> = ({ testid = "lean-summary" }) => {
  const { rows, account } = usePositions();
  const acct = account.account;
  // the same figure as in the rows: since entry when every entry is known, else what the chain has not settled yet, under its own name
  const known = !!rows && rows.every((r) => r.since), of = (r: NonNullable<typeof rows>[number]) => (known ? r.since!.pnl : r.pnl);
  const pnl = rows ? rows.reduce<bigint | null>((s, r) => { const v = of(r); return s === null || v === null ? null : s + v; }, 0n) : null;
  return (
    <Panel title="Account summary" testid={testid}>
      <StatGrid>
        <Stat label={ACCOUNT_EQUITY_LABEL} testid="lean-summary-equity" value={acct === undefined ? "…" : acct ? usd(acct.equity) : "–"} hint={ACCOUNT_EQUITY_HINT} />
        <Stat label="Collateral" testid="lean-summary-collateral" value={acct === undefined ? "…" : acct ? usd(acct.capital) : "no account yet"} hint="Free collateral in your trading account" />
        <Stat label={known ? "Unrealised PnL" : "Unsettled PnL"} testid="lean-summary-pnl" tone={pnl === null || !pnlTone(pnl) ? null : pnl > 0n ? "long" : "short"} value={pnl === null ? "–" : pnlText(pnl)} hint={known ? "Open positions at the mark price against your entries, before fees and funding" : "Not yet moved into your collateral; – when a position's PnL is not readable"} />
        <Stat label="Open positions" testid="lean-summary-positions" value={rows ? String(rows.length) : "…"} />
      </StatGrid>
    </Panel>
  );
};
