"use client";

/** small pieces shared by LeanPortfolio and LeanDashboard: hash tabs and the account summary stats */
import { useCallback, useEffect, useState, type FC } from "react";
import { Panel, Stat, StatGrid, usd } from "../ui";
import { ACCOUNT_EQUITY_HINT, ACCOUNT_EQUITY_LABEL } from "@/lib/engine/leg-health-copy";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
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

export const AccountStats: FC<{ testid?: string; /** with the money in the markets where the wallet has an account of its own; without: the one trading account only */ all?: boolean }> = ({ testid = "lean-summary", all }) => {
  const { rows, account, markets } = usePositions();
  const seats = all ? (markets.items ?? []).flatMap((x) => (x.seat ? [{ account: x.seat.account, at: x.address.toBase58() }] : [])) : [], unread = !!all && !!markets.items?.some((x) => x.walletUnknown);
  const own = account.account, sum = (f: (a: { equity: bigint; capital: bigint }) => bigint) => [...(own ? [own] : []), ...seats.map((x) => x.account)].reduce((s, a) => s + f(a), 0n);
  // a total with a part missing is not a total
  // at the same price as the rows below: what the live price has moved since the chain's own
  const liveAt = (at: string) => rows?.find((r) => r.key === at)?.live, inSeats = seats.reduce((s, x) => s + seatWorth(x.account, liveAt(x.at)), 0n);
  const acct = own === undefined || (all && !markets.items) ? undefined : unread ? null : own || seats.length ? { equity: (own?.equity ?? 0n) + inSeats, capital: sum((a) => a.capital) } : null;
  // the same figure as in the rows: since entry when every entry is known, else what the chain has not settled yet, under its own name
  const known = !!rows && rows.every((r) => r.since), of = (r: NonNullable<typeof rows>[number]) => (known ? r.since!.pnl : r.pnl);
  const pnl = rows ? rows.reduce<bigint | null>((s, r) => { const v = of(r); return s === null || v === null ? null : s + v; }, 0n) : null;
  return (
    <Panel title="Account summary" testid={testid}>
      <StatGrid>
        <Stat label={ACCOUNT_EQUITY_LABEL} testid="lean-summary-equity" value={acct === undefined ? "…" : acct ? usd(acct.equity) : "–"} hint={ACCOUNT_EQUITY_HINT} />
        <Stat label="Collateral" testid="lean-summary-collateral" value={acct === undefined ? "…" : acct ? usd(acct.capital) : unread ? "–" : "no account yet"} hint={seats.length ? "Not behind a position. What a market lets you take out can be less" : "Free collateral in your trading account"} />
        <Stat label={known ? "Unrealised PnL" : "Unsettled PnL"} testid="lean-summary-pnl" tone={pnl === null || !pnlTone(pnl) ? null : pnl > 0n ? "long" : "short"} value={pnl === null ? "–" : pnlText(pnl)} hint={known ? (rows!.some((r) => r.parts) ? "Open positions at the price now, after what the fills cost. A position's own figure says whether funding is in" : "Open positions at the mark price against your entries, before fees and funding") : "Not yet moved into your collateral; – when a position's PnL is not readable"} />
        <Stat label="Open positions" testid="lean-summary-positions" value={!rows ? "…" : unread && !rows.length ? "–" : String(rows.length)} />
      </StatGrid>
    </Panel>
  );
};
