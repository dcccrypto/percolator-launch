"use client";

import { FC } from "react";
import type { LauncherMarketView } from "@/lib/engine/addons/launcher";
import { formatUnits } from "@/lib/engine/units";
import { flagWords, userLabel } from "@/lib/feeds/client";
import { MarketWarnings, UserTokenLine } from "./UserTokenNotes";

const short = (s: string) => `${s.slice(0, 4)}…${s.slice(-4)}`;
const pct = (bps: bigint) => `${Number(bps) / 100}%`;

/** markets created through the Percolator launcher (the app lists only records of the deployment's own launcher config) */
export const LauncherMarketsTable: FC<{ markets: LauncherMarketView[] | undefined; unchecked?: boolean }> = ({ markets, unchecked }) => (
  <section data-testid="launcher-markets" className="rounded-sm border border-[var(--border)] p-4">
    <h2 className="mb-2 font-medium">Launcher markets</h2>
    {unchecked && <p data-testid="launcher-markets-unchecked" role="alert" className="mb-2 text-[13px]">Some markets could not be checked right now, so this list may be incomplete. It retries on its own.</p>}
    <div className="overflow-x-auto">
    <table className="w-full text-[13px] [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:py-1 [&_th]:font-normal">
      <thead><tr className="text-left text-[var(--text-muted)]"><th>Market</th><th>Price</th><th>Feed</th><th>Trading fee</th><th>Creator share</th><th>Status</th><th>Verified</th></tr></thead>
      <tbody>
        {markets === undefined && <tr><td colSpan={7}>Loading…</td></tr>}
        {markets?.length === 0 && !unchecked && <tr><td colSpan={7} data-testid="launcher-markets-empty">No launcher markets yet.</td></tr>}
        {markets?.map((m) => (
          <tr key={m.market.toBase58()} data-testid={`launcher-market-${m.market.toBase58()}`}>
            <td className="whitespace-nowrap">#{m.marketId.toString()} {m.user ? `${userLabel(m.user.displaySymbol, m.user.mint, m.user.flags)} ` : ""}{short(m.market.toBase58())}{m.user ? <UserTokenLine mint={m.user.mint} /> : null}<MarketWarnings it={m} /></td>
            <td>${formatUnits(m.markPrice, 6, 2)}</td><td>{m.feedLabel}</td><td>{pct(m.tradeFeeBps)}</td><td>{pct(m.creatorBps)}</td><td>{m.status}</td>
            <td data-testid={`launcher-verified-${m.market.toBase58()}`} data-verified={m.user ? "user" : m.waiting ? "waiting" : m.verified ? "yes" : "no"}>{m.user ? ["User token", ...flagWords(m.user.flags)].join(", ") : m.waiting ? "Oracle stale: waiting for the price feed (it resumes by itself)" : m.verified ? "Verified" : "Not verified yet"}</td>
          </tr>
        ))}
      </tbody>
    </table>
    </div>
  </section>
);
