"use client";

/** small pieces shared by LeanPortfolio and LeanDashboard: hash tabs and the account summary stats */
import { useCallback, useEffect, useState, type FC } from "react";
import { Panel, Stat, StatGrid, usd } from "../ui";
import { ACCOUNT_EQUITY_HINT, ACCOUNT_EQUITY_LABEL } from "@/lib/engine/leg-health-copy";
import { usePositions } from "../shared";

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
  const pnl = rows ? rows.reduce<bigint | null>((s, r) => (s === null || r.pnl === null ? null : s + r.pnl), 0n) : null;
  return (
    <Panel title="Account summary" testid={testid}>
      <StatGrid>
        <Stat label={ACCOUNT_EQUITY_LABEL} testid="lean-summary-equity" value={acct === undefined ? "…" : acct ? usd(acct.equity) : "–"} hint={ACCOUNT_EQUITY_HINT} />
        <Stat label="Collateral" testid="lean-summary-collateral" value={acct === undefined ? "…" : acct ? usd(acct.capital) : "no account yet"} hint="Free collateral in your trading account" />
        <Stat label="Unrealised PnL" testid="lean-summary-pnl" tone={pnl === null || pnl === 0n ? null : pnl > 0n ? "long" : "short"} value={pnl === null ? "–" : usd(pnl, 2)} hint="Sum over open positions; – when a position's PnL is not readable" />
        <Stat label="Open positions" testid="lean-summary-positions" value={rows ? String(rows.length) : "…"} />
      </StatGrid>
    </Panel>
  );
};
