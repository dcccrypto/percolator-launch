"use client";

/** A market's liquidity as its creator sees it: what the pool holds and what it made, who is on the other side, and what a price move would do. Display only (views/pool-book.ts). */
import { type FC, type ReactNode } from "react";
import useSWR from "swr";
import Link from "next/link";
import { describeEntryPrice } from "@/lib/entry-price-display";
import { indexerUrl } from "@/lib/engine/indexer-url";
import { LEAN_SLOW_POLL_MS } from "@/lib/engine/poll";
import { againstTraders, EVENTS_ASKED, onMove, type Holder, type MarkAt, type Point, type Sides } from "@/lib/engine/addons/views/pool-book";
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

/** closes without a row are not in the feed of trades, so they are asked for this often */
const TOLD_MS = 15_000;
/**
 * What the indexer tells of closes that may have no row among the trades: `unresolved_fill` of all markets (one can name no market), and `dead_leg_cleared` of this one: a position taken away without a
 * trade, in a market that ends or when nothing was left of it. Both or neither: a list that does not answer leaves an error, and is asked again
 */
export function useTold(market: string) {
  const base = indexerUrl();
  return useSWR<{ slab_address: string | null }[]>(base ? `${base}/lean/events?told=${market}` : null, async () => (await Promise.all(["kind=unresolved_fill", `kind=dead_leg_cleared&market=${market}`].map(async (q) => {
    const r = await fetch(`${base}/lean/events?${q}&limit=${EVENTS_ASKED}`, { cache: "no-store" }), j = r.ok ? ((await r.json()) as { events?: unknown }).events : null;
    if (!Array.isArray(j)) throw new Error(`indexer HTTP ${r.status}`);
    return j as { slab_address: string | null }[];
  }))).flat(), { refreshInterval: TOLD_MS, onErrorRetry: (_e, _k, _c, again, o) => { setTimeout(() => void again(o), TOLD_MS); } });
}

const signed = (v: bigint | null | undefined) => (v == null ? "–" : moneyText(v, { signed: true }));
const sideOf = (v: bigint) => (v < 0n ? "text-short" : v > 0n ? "text-long" : "text-ink");

/** what the pool made against traders over time, one line around zero */
export const AgainstChart: FC<{ points: Point[] }> = ({ points }) => {
  if (points.length < 2) return null;
  const W = 600, H = 96, t0 = points[0]!.at, t1 = points.at(-1)!.at, vs = points.map((p) => Number(p.v));
  const hi = Math.max(0, ...vs), lo = Math.min(0, ...vs), span = hi - lo || 1;
  const x = (at: number) => ((at - t0) / (t1 - t0 || 1)) * W, y = (v: number) => 4 + ((hi - v) / span) * (H - 8);
  const last = points.at(-1)!.v;
  return (
    <svg data-testid="pool-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Against traders over time, now ${signed(last)}`} className={`h-24 w-full ${sideOf(last)}`}>
      <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="stroke-line" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <polyline points={points.map((p) => `${x(p.at).toFixed(1)},${y(Number(p.v)).toFixed(1)}`).join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
};

/** the line ends at the price of now, so that it agrees with the holders' table */
export const poolLine = (fills: Parameters<typeof againstTraders>[0], market: string, marks: MarkAt[] | undefined, now: MarkAt | null, sides: Sides | null): Point[] | null =>
  !marks || !now || !sides ? null : againstTraders(fills, market, [...marks.filter((m) => m.at < now.at), now], sides);

/** instead of a figure or a list that would be a guess */
export const NotKnown: FC<{ what: string; testid: string }> = ({ what, testid }) => <p data-testid={testid} className="text-soft">{what} not known: the record of this market&apos;s trades may not be complete.</p>;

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
