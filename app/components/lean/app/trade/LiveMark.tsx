"use client";

/**
 * The only components that draw a live price. Each is a small leaf: when a price ticks, only the leaf that shows it re-renders, never its page.
 * They draw text and nothing else. Money (order ticket, limits, profit, margin, liquidation) never reads from here (hooks/useLiveMark.ts says why and a test enforces it).
 * Width: tabular digits and fixed decimals (formatLive), so a tick does not move the neighbours.
 */
import { memo, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { markUsd } from "@/hooks/lean/useIndexStats";
import { formatLive, useLiveMark } from "@/hooks/useLiveMark";
import { livePxText, tokenPxText, tokensPer } from "@/lib/engine/per-token";
import { useLivePrice } from "@/hooks/lean/addons/useLivePrice";
import { usePagePrice } from "@/lib/live/page-price";
import { useDisplayMark } from "../displayMarks";

/** the headline price of the trade bar: live while live, the chain's mark in grey when the stream is paused, the chain's mark as before when there is no stream */
export const LiveMarkText: FC<{ it: MarketItem }> = memo(function LiveMarkText({ it }) {
  const mark = useDisplayMark(it), per = tokensPer(it), m = useLiveMark(it, markUsd({ markPrice: mark }));
  const text = m.status === "live" && per !== null ? formatLive(m.shown / Number(per)) : tokenPxText(mark, per);
  return (
    <span data-testid="lean-mark" data-live={m.status} title={m.status === "live" ? "Live price from the exchange. Profit is shown at it; liquidations are decided at the mark (see Mark)" : m.status === "stale" ? "The live price is paused; this is the mark: what liquidations are decided at" : "Mark price: what liquidations are decided at"}
      className={`inline-flex items-center gap-1.5 ${m.status === "stale" ? "text-[var(--text-dim)]" : "text-[var(--text)]"}`}>
      {/* a fixed-size dot: green while live, grey when paused; nothing to show with no stream */}
      <span aria-hidden="true" data-testid="lean-live-dot" className={`inline-block h-1.5 w-1.5 shrink-0 rounded-full ${m.status === "live" ? "bg-[var(--long)]" : m.status === "stale" ? "bg-[var(--text-dim)]" : "bg-transparent"}`} />
      {text}
    </span>
  );
});

/** "live 104.2, trades at 103.9" when the two differ by more than a few basis points; "live paused 4s, trades at ..." when the stream stops. Null when there is no stream. */
export const LiveNote: FC<{ it: MarketItem }> = memo(function LiveNote({ it }) {
  const m = useLiveMark(it, markUsd({ markPrice: useDisplayMark(it) }));
  if (m.status === "off") return null;
  return (
    <span data-testid="lean-live-note" data-differs={m.differs || m.status === "stale" ? "1" : "0"} className={`inline-block min-w-[36ch] ${m.status === "stale" || m.differs ? "text-[var(--warn,var(--text))]" : "text-[var(--text-dim)]"}`}>
      {m.note ?? "live, in line with the mark"}
    </span>
  );
});

/** a price in a list row or the market picker: live for the majors (a few shared keys), the chain's mark for the rest and with no stream */
export const LivePx: FC<{ it: MarketItem; active?: boolean }> = memo(function LivePx({ it, active = true }) {
  const mark = useDisplayMark(it), m = useLiveMark(it, markUsd({ markPrice: mark }), { tokens: false, active });
  return <span data-live={m.status} className={m.status === "stale" ? "text-[var(--text-dim)]" : undefined}>{m.status === "live" ? formatLive(m.shown) : tokenPxText(mark, tokensPer(it))}</span>;
});

const quiet = (it: MarketItem): MarketItem => (it.bySeat ? { ...it, bySeat: undefined } : it);
const Served: FC<{ it: MarketItem; on: boolean }> = memo(function Served({ it, on }) {
  const p = useLivePrice(on ? it : quiet(it));
  return <span data-live={p.state}>{(p.state === "live" ? livePxText : tokenPxText)(p.px, tokensPer(it))}</span>;
});
const Same: FC<{ it: MarketItem }> = memo(function Same({ it }) { const p = usePagePrice(it); return <span data-live={p.state}>{livePxText(p.px, tokensPer(it))}</span>; });
/** a price in the list of markets: what the price servers say while its row is in sight (`on`), the chain's mark otherwise. The market on screen (`here`) reads the same number as the header */
export const RowPx: FC<{ it: MarketItem; on: boolean; here?: boolean }> = ({ it, on, here }) => (!it.bySeat ? <LivePx it={it} active={on} /> : here ? <Same it={it} /> : <Served it={it} on={on} />);
