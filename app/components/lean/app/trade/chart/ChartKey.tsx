"use client";

/** What is on the chart, in two words each, and the sentence behind them one tap away. The candles and the mark are two different prices and are never to be read as one. */
import { useState, type FC } from "react";
import { ACCENT } from "@/lib/tv/theme";
import type { CandleKind, HistoryState } from "@/lib/tv/lean/provider";

export const CANDLE_NAMES: Record<CandleKind, string> = { dex: "DEX price", index: "Index price", mark: "Mark price" };
const ABOUT: Record<CandleKind, string> = {
  dex: "Candles are the price the token trades at in its own pools. The purple line is Percolator's mark: your position is valued, and liquidated, at the mark. The two can differ. The bars below are the dollars traded in the token's pool; the number at Volume is that of the candle you point at, else of the newest, which has only just begun.",
  index: "Candles are the price on public exchanges. The purple line is Percolator's mark: your position is valued, and liquidated, at the mark. The two can differ.",
  mark: "Candles are Percolator's mark, the price your position is valued and liquidated at.",
};

const WITHOUT: Record<HistoryState, string> = {
  shown: "",
  refused: " The earlier price history found for this token does not match this market, so it is not shown.",
  missing: " The earlier price history has not arrived yet. The chart fills in by itself when it does.",
  "at-mark": " There is no price history and no live price right now, so the chart shows Percolator's mark until one arrives.",
};

export const ChartKey: FC<{ kind: CandleKind; history?: HistoryState }> = ({ kind, history = "shown" }) => {
  const [open, setOpen] = useState(false);
  const shows: CandleKind = history === "at-mark" ? "mark" : kind;
  return (
    <div className="relative flex min-w-0 items-center gap-2 text-[10px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">
      <button type="button" data-testid="chart-key" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="flex min-h-7 items-center gap-3 whitespace-nowrap">
        <span className="flex items-center gap-1"><span aria-hidden="true" className="inline-block h-2.5 w-1.5" style={{ background: "var(--long)" }} /><span aria-hidden="true" className="-ml-0.5 inline-block h-2.5 w-1.5" style={{ background: "var(--short)" }} />{CANDLE_NAMES[shows]}</span>
        {kind !== "mark" && <span className="flex items-center gap-1"><span aria-hidden="true" className="inline-block h-0.5 w-3" style={{ background: ACCENT }} />Mark</span>}
        <span aria-hidden="true" className="flex h-3.5 w-3.5 items-center justify-center rounded-full border border-[var(--border)] text-[8px] normal-case">i</span>
        {history !== "shown" && <span data-testid="chart-no-history" className="normal-case tracking-normal text-[var(--warning)]">{history === "at-mark" ? `no ${kind === "index" ? "index" : "DEX"} price` : history === "missing" ? "history delayed" : "no history"}</span>}
      </button>
      {open && (
        <div role="note" data-testid="chart-key-about" className="absolute left-0 top-full z-20 mt-1 w-[min(80vw,340px)] border border-[var(--border)] bg-[var(--bg-elevated)] p-2.5 text-[12px] normal-case leading-snug tracking-normal text-[var(--text)] shadow-xl">
          {ABOUT[shows]}{WITHOUT[history]}
        </div>
      )}
    </div>
  );
};
