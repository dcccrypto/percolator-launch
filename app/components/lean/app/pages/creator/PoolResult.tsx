"use client";

/** A market's liquidity as its creator sees it: what the pool holds and what it made, who is on the other side, and what a price move would do. Display only (views/pool-book.ts). */
import { type FC, type ReactNode } from "react";
import useSWR from "swr";
import Link from "next/link";
import { describeEntryPrice } from "@/lib/entry-price-display";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { againstTraders, onMove, type Against, type Holder, type MarkAt, type Sides } from "@/lib/engine/addons/views/pool-book";
import { DataTable, Figure, Help, TwoLines, moneyText, type Column } from "../../kit";

/** hourly mark prices of one market as the indexer keeps them, in the unit of the mark itself; null when there is no indexer or no answer */
export function useMarks(market: string) {
  const base = indexerUrl();
  return useSWR<MarkAt[]>(base ? `${base}/lean/candles?market=${market}&secs=3600` : null, async (url: string) => {
    const r = await fetch(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
    const j = (await r.json()) as { candles?: { t?: unknown; c?: unknown }[] };
    return (j.candles ?? []).flatMap((c) => (typeof c.t === "number" && typeof c.c === "string" && /^\d{1,20}$/.test(c.c) ? [{ at: c.t, px: BigInt(c.c) }] : [])).sort((a, b) => a.at - b.at);
  }, { refreshInterval: LEAN_SLOW_POLL_MS, revalidateOnFocus: false });
}

const signed = (v: bigint | null | undefined) => (v == null ? "–" : moneyText(v, { signed: true }));
const sideOf = (v: bigint) => (v < 0n ? "text-short" : v > 0n ? "text-long" : "text-ink");

/** what the pool made against traders over time, one line around zero */
export const AgainstChart: FC<Against> = ({ points, until }) => {
  if (points.length < 2) return null;
  const W = 600, H = 96, t0 = points[0]!.at, t1 = points.at(-1)!.at, vs = points.map((p) => Number(p.v));
  const hi = Math.max(0, ...vs), lo = Math.min(0, ...vs), span = hi - lo || 1;
  const x = (at: number) => ((at - t0) / (t1 - t0 || 1)) * W, y = (v: number) => 4 + ((hi - v) / span) * (H - 8);
  const last = points.at(-1)!.v;
  return (
    <svg data-testid="pool-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Against traders over time, ${until === null ? "now" : "at its end"} ${signed(last)}`} className={`h-24 w-full ${sideOf(last)}`}>
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="stroke-line" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <polyline points={points.map((p) => `${x(p.at).toFixed(1)},${y(Number(p.v)).toFixed(1)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};

/** the line ends at the price of now, so that it agrees with the holders' table */
export const poolLine = (fills: Parameters<typeof againstTraders>[0], market: string, marks: MarkAt[] | undefined, now: MarkAt | null, sides: Sides | null): Against | null =>
  !marks || !now || !sides ? null : againstTraders(fills, market, [...marks.filter((m) => m.at < now.at), now], sides);

/** the line with its name; nothing while there is none. One that ends before now says when and why */
export const AgainstLine: FC<{ line: Against | null }> = ({ line }) => !line || line.points.length < 2 ? null : (
  <div className="mt-3 border-t border-line pt-3">
    <p className="flex items-center gap-1 text-label text-soft">Against traders{line.until === null ? "" : `, until ${new Date(line.until).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}`} <HelpOnLine /></p>
    <AgainstChart {...line} />
    {line.until === null ? null : <p data-testid="pool-chart-until" className="mt-1 text-label text-soft">Then a position was closed and the record has no price for it, so this line ends there. What the vault holds is read from the chain.</p>}
  </div>
);

/** "if RAY goes up 10 %, the pool loses about $14" for both directions; `lpSigned` units held by the pool */
export const PriceRisk: FC<{ name: string; lpSigned: bigint; mark: bigint; worth: bigint | null }> = ({ name, lpSigned, mark, worth }) => {
  if (mark <= 0n) return null;
  if (lpSigned === 0n) return <p data-testid="pool-risk" data-even="1" className="text-soft">Longs and shorts are even: a price move costs the vault nothing now.</p>;
  const rows = [10n, -10n].map((pct) => ({ pct, v: onMove(lpSigned, mark, pct) }));
  return (
    <div data-testid="pool-risk" className="flex flex-col gap-1">
      {rows.map(({ pct, v }) => (
        <p key={String(pct)} className="flex flex-wrap items-baseline justify-between gap-x-4">
          <span>If {name} goes {pct > 0n ? "up" : "down"} 10 %</span>
          <span>the vault {v < 0n ? "loses" : "makes"} about <span data-testid={`pool-risk-${pct > 0n ? "up" : "down"}`} className={`fig text-lead font-semibold ${v < 0n ? "text-short" : "text-long"}`}>{moneyText(v < 0n ? -v : v)}</span></span>
        </p>
      ))}
      {worth !== null && rows.some(({ v }) => -v > worth) ? <p className="text-warn">That is more than the vault holds: the insurance fund would pay the rest.</p> : null}
    </div>
  );
};

/** one holder against the pool, by what they hold; no names and no addresses, the wallet's page opens from the row */
export const Holders: FC<{ rows: Holder[]; tokens: (units: bigint) => string; price: (p: bigint) => string; value: (units: bigint) => bigint; you: string | null }> = ({ rows, tokens, price, value, you }) => {
  const columns: Column<Holder & { n: number }>[] = [
    { id: "who", label: "Trader", phone: "lead", cell: (h) => <Link href={`/trader/${h.trader}`} className="text-ink underline decoration-line-strong underline-offset-2">{h.trader === you ? "You" : `Trader ${h.n}`}</Link> },
    { id: "size", label: "Holds", align: "right", phone: "side", cell: (h) => <TwoLines top={<span className={h.held > 0n ? "text-long" : "text-short"}>{h.held > 0n ? "Long" : "Short"} <Figure kind="money" v={value(h.held)} /></span>} under={tokens(h.held)} /> },
    { id: "entry", label: "Entry", align: "right", phone: "fact", cell: (h) => {
      const entryDisplay = describeEntryPrice({ entryE6: h.entry, source: h.entry === null ? "unknown" : "server", formatPrice: price });
      return <span className="fig">{entryDisplay.text}</span>;
    } },
    { id: "pnl", label: "Their profit", align: "right", phone: "fact", cell: (h): ReactNode => <span className={`fig ${h.pnl === null ? "" : sideOf(h.pnl)}`}>{signed(h.pnl)}</span> },
  ];
  return <DataTable label="Who holds a position against the vault" rowTestid="pool-holder" rows={rows.map((h, i) => ({ ...h, n: i + 1 }))} rowKey={(h) => h.trader} columns={columns} />;
};

export const HelpOnLine: FC = () => <Help label="against traders">What traders&apos; fills have made at each price, turned round: up is money the vault won from them. Fees and funding are not in it.</Help>;
