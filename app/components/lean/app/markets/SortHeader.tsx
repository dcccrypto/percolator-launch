"use client";

/** The header of the market list with sorting: a press sorts high to low, the next low to high, the third gives the list's own order back. Unknown figures stay last. */
import type { FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokensPer, tokenUsd } from "@/lib/engine/per-token";
import { openInterestNotional } from "../shared";

export type SortKey = "price" | "change" | "volume" | "funding" | "oi" | "lev";
export interface Sort { key: SortKey; down: boolean }
export const nextSort = (cur: Sort | null, key: SortKey): Sort | null => (cur?.key !== key ? { key, down: true } : cur.down ? { key, down: false } : null);

export interface Figures { change: (it: MarketItem) => number | null; volume: (it: MarketItem) => number | null }
const figure = (it: MarketItem, k: SortKey, f: Figures): number | null => {
  switch (k) {
    case "price": return tokenUsd(it.markPrice, tokensPer(it)); // as the row shows it: for one token, not for the market's own unit
    case "change": return f.change(it);
    case "volume": return f.volume(it);
    case "funding": return it.funding.kind === "relay" ? Number(it.funding.rateE6) : null;
    case "oi": { const v = openInterestNotional(it); return v === null ? null : Number(v); }
    case "lev": return it.limits ? Number(it.limits.maxLevX100) : it.margins && it.margins.imBps > 0n ? 1e6 / Number(it.margins.imBps) : null;
  }
};
export function sortMarkets(list: readonly MarketItem[], sort: Sort | null, f: Figures): MarketItem[] {
  if (!sort) return [...list];
  return list.map((it, i) => ({ it, i, v: figure(it, sort.key, f) })).sort((a, b) => (a.v === null || b.v === null ? (a.v === null ? 1 : 0) - (b.v === null ? 1 : 0) : sort.down ? b.v - a.v : a.v - b.v) || a.i - b.i).map((x) => x.it);
}

const COLS: { key: SortKey; label: string; wide?: boolean }[] = [
  { key: "price", label: "Mark" }, { key: "change", label: "24h" }, { key: "volume", label: "Volume 24h", wide: true }, { key: "funding", label: "Funding 8h", wide: true }, { key: "oi", label: "Open interest", wide: true }, { key: "lev", label: "Max lev", wide: true },
];
export const SortHeader: FC<{ sort: Sort | null; onSort: (s: Sort | null) => void }> = ({ sort, onSort }) => (
  <div role="group" aria-label="Sort markets" className="grid grid-cols-[minmax(140px,2fr)_1fr_1fr] items-center gap-2 px-4 py-1 text-[10px] font-medium uppercase tracking-[0.12em] text-[var(--text-dim)] lg:grid-cols-[minmax(170px,2.2fr)_1fr_0.7fr_0.8fr_0.8fr_0.9fr_0.6fr_1fr]">
    <div>Market</div>
    {COLS.map((c) => {
      const on = sort?.key === c.key;
      return (
        <button key={c.key} type="button" data-testid={`lean-sort-${c.key}`} aria-pressed={on} aria-label={`Sort by ${c.label}${on ? (sort.down ? ", now high to low" : ", now low to high") : ""}`} onClick={() => onSort(nextSort(sort, c.key))}
          className={`min-h-7 whitespace-nowrap text-right uppercase tracking-[inherit] pointer-coarse:min-h-11 hover:text-[var(--text)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${c.wide ? "max-lg:hidden" : ""} ${on ? "text-[var(--text)]" : ""}`}>
          {c.label}<span aria-hidden="true">{on ? (sort.down ? " ↓" : " ↑") : ""}</span>
        </button>
      );
    })}
    <div className="text-right max-lg:hidden">Status</div>
  </div>
);
