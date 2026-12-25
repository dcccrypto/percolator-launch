"use client";

/**
 * The only components that draw a live price, as text. Each is a small leaf: a tick re-renders the leaf, not its page. They hand the number to nobody (hooks/useLiveMark.ts).
 * In a build without a live stream they draw exactly what was there before.
 */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { sinceEntry } from "@/lib/engine/entry";
import { formatMarkPrice } from "@/lib/format";
import { getLiveWsUrl } from "@/lib/price-ws-url";
import { useLivePriceOf, useMarkAge } from "@/hooks/useLiveMark";
import { mono, usd } from "../ui";

const LIVE_HINT = "Live price, heard less than 2 seconds ago. For looking only: orders, margin and liquidation use the mark";
const MARK_HINT = "Mark price: what positions are valued at";
/** THE unit of every price here: USD per unit of the market, as the tables and the bar write the mark. A page that writes prices per token must divide by the market's tokens per unit here, for both */
const inPageUnit = (_it: MarketItem, usdPerUnit: number): number => usdPerUnit;
const markText = (it: MarketItem): string => formatMarkPrice(inPageUnit(it, Number(it.markPrice) / 1e6));
/** fixed decimals, so that the digits keep their width while the price moves */
const digits = (p: number): string => (p >= 1000 ? formatMarkPrice(p) : p >= 1 ? `$${p.toFixed(4)}` : `$${p.toPrecision(4)}`);
const liveText = (it: MarketItem, live: number): string => digits(inPageUnit(it, live));
const Dot = () => <span aria-hidden="true" data-testid="lean-live-dot" className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-[var(--long)] align-middle" />;

/** the big price of the trade page: the live one with the mark under it, else the mark, with its age once that is over 10 s */
export const LiveHeadline: FC<{ it: MarketItem }> = ({ it }) => {
  const live = useLivePriceOf(it), age = useMarkAge(it, live === null), big = "text-base font-bold tabular-nums text-[var(--text)] md:text-2xl";
  const mark = markText(it);
  if (!getLiveWsUrl()) return <span data-testid="lean-mark" title={MARK_HINT} className={big} style={mono}>{mark}</span>;
  const small = "text-[10px] tabular-nums text-[var(--text-secondary)]";
  return (
    <span className="flex shrink-0 flex-col leading-tight" style={mono}>
      {live !== null
        ? <><span data-testid="lean-live-price" title={LIVE_HINT} className={big}><Dot />{liveText(it, live)}</span><span title={MARK_HINT} className={small}>live · mark <span data-testid="lean-mark">{mark}</span></span></>
        : <><span data-testid="lean-mark" title={MARK_HINT} className={big}>{mark}</span><span data-testid="lean-mark-age" className={small}>mark{age ? ` · ${age}` : ""}</span></>}
    </span>
  );
};

/** true once the element has been in view for a moment: a list asks for the rows that are looked at, not for all of them */
function useLookedAt(on: boolean) {
  const ref = useRef<HTMLSpanElement>(null), [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!on || !ref.current || typeof IntersectionObserver === "undefined") return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver((e) => { clearTimeout(t); if (e.at(-1)!.isIntersecting) t = setTimeout(() => setSeen(true), 600); else setSeen(false); });
    io.observe(ref.current);
    return () => { clearTimeout(t); io.disconnect(); };
  }, [on]);
  return { ref, seen };
}

/** a price in a table: the live one while there is one, else `children` (the mark, as the table writes it) with its age. `named`: say the mark under a live price */
export const LivePx: FC<{ it: MarketItem; named?: boolean; children: ReactNode }> = ({ it, named, children }) => {
  const on = !!getLiveWsUrl(), { ref, seen } = useLookedAt(on), live = useLivePriceOf(it, seen), age = useMarkAge(it, live === null);
  if (!on) return <>{children}</>;
  const sub = live !== null ? (named ? `mark ${markText(it)}` : null) : age;
  return (
    <span ref={ref} data-live={live !== null ? "1" : "0"} title={live !== null ? LIVE_HINT : MARK_HINT}>
      {live !== null ? <><Dot />{liveText(it, live)}</> : children}
      {sub && <span className="block text-[11px] text-[var(--text-dim)]">{sub}</span>}
    </span>
  );
};

/** what the position would show since entry if the mark stood at the live price now; nothing when there is no live price or no known entry. The chain's own figure stays above it */
export const LivePnl: FC<{ it: MarketItem; side: "long" | "short"; size: bigint | null; entry: bigint | null }> = ({ it, side, size, entry }) => {
  const known = size !== null && entry !== null, live = useLivePriceOf(it, known);
  if (!known || live === null) return null;
  const v = sinceEntry(side === "long" ? size : -size, entry, BigInt(Math.round(live * 1e6))), c = v.pnl > -10_000n && v.pnl < 10_000n ? 0n : v.pnl;
  return (
    <div data-testid="lean-live-pnl" title="Your entry against the live price, heard less than 2 seconds ago. For looking only: fees and funding are not in it, and closing, margin and liquidation use the mark" className="mt-1 text-[11px] text-[var(--text-secondary)]" style={mono}>
      <span className="block whitespace-nowrap">PnL at live price, now</span>
      <span className="whitespace-nowrap" style={{ color: c === 0n ? undefined : c > 0n ? "var(--long)" : "var(--short)" }}>{usd(c)} ({v.bps > 0n ? "+" : ""}{(Number(v.bps) / 100).toFixed(2)}%)</span>
    </div>
  );
};
