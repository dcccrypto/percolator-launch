"use client";

/** the landing page's market list on the Lean engine: the six busiest tradable markets, in the compact market-row style */
import { useEffect, useState } from "react";
import Link from "next/link";
import { MarketHeaderRow, MarketRow, useOrderedMarkets } from "../shared";
import { LookNote, RETRYING_TEXT } from "../ui";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { openBlockLine } from "@/lib/engine/addons/views/user-price";

/** bars alone for this long at most: after it the wait is also said */
const SAY_AFTER_MS = 2_000;

export default function LeanHomeMarkets() {
  const m = useOrderedMarkets(true);
  const [waited, setWaited] = useState(false);
  useEffect(() => { const t = setTimeout(() => setWaited(true), SAY_AFTER_MS); return () => clearTimeout(t); }, []);
  // markets you can open on now; with none, the paused ones (labelled) rather than an empty list
  const live = m.ordered.filter((it) => marketGroup(it) === "live");
  const closesOnly = (it: (typeof live)[number]) => isMarketStale(it) || !!openBlockLine(it); // no live price, or a mark far from its token's
  const fresh = live.filter((it) => !closesOnly(it));
  const held = live.filter((it) => closesOnly(it) && it.position); // a paused market you hold a position in stays visible (closes work)
  const top = (fresh.length > 0 ? [...held, ...fresh] : live).slice(0, 6);
  return (
    <div data-testid="lean-home-markets" className="rounded-sm border border-[var(--border)] bg-[var(--panel-bg)]">
      <LookNote m={m} />
      <MarketHeaderRow compact />
      {!m.items ? (
        m.error || m.addonsError ? <p data-obs="error" data-testid="lean-home-markets-error" className="border-t border-[var(--border)] px-4 py-6 text-[13px] text-[var(--text-secondary)]">Markets are not reachable right now. They load again on their own.</p>
          : <div data-testid="lean-home-markets-loading" className="space-y-px">{waited && <p className="border-t border-[var(--border)] px-4 py-3 text-[13px] text-[var(--text-secondary)]">{RETRYING_TEXT}</p>}{[0, 1, 2].map((i) => <div key={i} className="h-[52px] animate-pulse border-t border-[var(--border)]" />)}</div>
      ) : top.length === 0 ? (
        <p data-testid="lean-home-markets-empty" className="border-t border-[var(--border)] px-4 py-6 text-[13px] text-[var(--text-secondary)]">No market is trading yet. <Link className="underline" href="/create">Launch the first one</Link>.</p>
      ) : top.map((it) => <MarketRow key={it.address.toBase58()} it={it} name={m.nameOf(it)} compact />)}
    </div>
  );
}
