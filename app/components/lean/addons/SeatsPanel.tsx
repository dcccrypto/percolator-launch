"use client";

/** Portfolio: the wallet's money, market by market. Each market holds its own, so a loss in one never touches another. */
import type { FC } from "react";
import Link from "next/link";
import { useLeanAccount, useLeanMarkets } from "@/components/lean/app/LeanAppProvider";
import { Panel, mono, usd } from "@/components/lean/app/ui";
import { marketName } from "@/lib/engine/addons/views/read";

export const SeatsPanel: FC = () => {
  const a = useLeanAccount(), m = useLeanMarkets();
  const mine = (m.items ?? []).filter((it) => !!it.seat), unread = (m.items ?? []).some((it) => it.bySeat && it.seat === undefined);
  const total = mine.reduce((s, it) => s + it.seat!.account.equity, 0n);
  return (
    <Panel title="Your money" testid="seats-panel" pad={false}>
      <p className="px-4 pb-3 text-[13px] text-[var(--text-secondary)]">In your wallet: <span className="tabular-nums text-[var(--text)]" style={mono}>{a.tokenBalance == null ? "…" : usd(a.tokenBalance)}</span>. In markets: <span data-testid="seats-total" className="tabular-nums text-[var(--text)]" style={mono}>{m.items ? usd(total) : "…"}</span>. Each market holds its own money: a loss in one never touches another.</p>
      {unread && <p data-testid="seats-unread" className="px-4 pb-3 text-[13px] text-[var(--warning)]">Your accounts could not be read right now. It retries on its own.</p>}
      {mine.map((it) => (
        <Link key={it.address.toBase58()} data-testid="seats-row" data-market={it.address.toBase58()} href={`/trade/${it.address.toBase58()}`} className="grid grid-cols-[minmax(0,2fr)_1fr_1fr] items-center gap-3 border-t border-[var(--border)] px-4 py-3 text-[13px] transition-colors hover:bg-[var(--accent)]/[0.04]">
          <span className="truncate font-semibold text-[var(--text)]">{marketName(it, m.items)}</span>
          <span className="text-right tabular-nums" style={mono}>{usd(it.seat!.account.equity)}</span>
          <span className="text-right tabular-nums text-[var(--text-secondary)]" style={mono}>{it.position ? `${it.position.side} ${usd(it.position.notional)}` : "no position"}</span>
        </Link>
      ))}
      {m.items && !unread && mine.length === 0 && <p data-testid="seats-none" className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--text-secondary)]">Nothing in a market yet. <Link className="underline" href="/markets">Pick one</Link>.</p>}
    </Panel>
  );
};
