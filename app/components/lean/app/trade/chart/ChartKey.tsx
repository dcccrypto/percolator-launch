"use client";

/** What is on the chart, in two words each, and the sentence behind them one tap away. The candles and the mark are two different prices and are never to be read as one. */
import { useEffect, useRef, useState, type FC } from "react";
import { reach, ringIn } from "../../../kit/base";
import type { CandleKind, HistoryState } from "@/lib/tv/lean/provider";

export const CANDLE_NAMES: Record<CandleKind, string> = { dex: "DEX price", index: "Index price", mark: "Mark price" };
const ABOUT: Record<CandleKind, string> = {
  dex: "Candles are the price the token trades at in its own pools. The dotted grey line, drawn where it is not at the price, is Percolator's mark: liquidations are decided at the mark, and profit is shown at the live price. The two can differ. The bars below are the dollars traded in the token's pool; the numbers over the chart are those of the candle you point at.",
  index: "Candles are the price on public exchanges. The dotted grey line, drawn where it is not at the price, is Percolator's mark: liquidations are decided at the mark, and profit is shown at the live price. The two can differ.",
  mark: "Candles are Percolator's mark, the price liquidations are decided at. Profit is shown at the live price.",
};

const WITHOUT: Record<HistoryState, string> = {
  shown: "",
  refused: " The earlier price history found for this token does not match this market, so it is not shown.",
  missing: " The earlier price history has not arrived yet. The chart fills in by itself when it does.",
  "at-mark": " There is no price history and no live price right now, so the chart shows Percolator's mark until one arrives.",
};

export const ChartKey: FC<{ kind: CandleKind; history?: HistoryState; /** the mark, as the page writes it */ mark?: string; /** it has not been updated for some minutes */ still?: boolean }> = ({ kind, history = "shown", mark, still }) => {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const out = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); }, key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); button.current?.focus(); } };
    document.addEventListener("pointerdown", out); document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("pointerdown", out); document.removeEventListener("keydown", key, true); };
  }, [open]);
  const shows: CandleKind = history === "at-mark" ? "mark" : kind;
  return (
    <div ref={box} className="relative flex min-w-0 items-center text-label text-soft">
      <button ref={button} type="button" data-k="key" data-testid="chart-key" aria-expanded={open} aria-label={`${CANDLE_NAMES[shows]}${kind !== "mark" ? ` and mark${mark ? ` ${mark}` : ""}${still ? ", not moving" : ""}` : ""}: what they are`} onClick={() => setOpen((o) => !o)} className={`relative flex min-h-7 cursor-pointer items-center gap-3 whitespace-nowrap hover:text-ink ${reach} ${ringIn}`}>
        <span className="flex items-center gap-1"><span aria-hidden="true" className="inline-block h-2.5 w-1.5" style={{ background: "var(--long)" }} /><span aria-hidden="true" className="-ml-0.5 inline-block h-2.5 w-1.5" style={{ background: "var(--short)" }} /><span className={`md:max-lg:hidden ${history !== "shown" ? "max-md:hidden" : ""}`}>{CANDLE_NAMES[shows]}</span></span>
        {kind !== "mark" && <span className="flex items-center gap-1 max-md:hidden"><span aria-hidden="true" className="inline-block w-3 border-t border-dotted border-soft" />Mark{mark ? <span className="fig text-ink">{mark}</span> : null}{still ? <span data-testid="chart-mark-still" className="md:max-xl:hidden">not moving</span> : null}</span>}
        <span aria-hidden="true" className={`grid size-[15px] shrink-0 place-items-center rounded-full border text-label font-semibold leading-none ${history !== "shown" ? "border-line-strong md:max-lg:border-warn md:max-lg:text-warn" : "border-line-strong"}`}>?</span>
        {history !== "shown" && <span data-testid="chart-no-history" className="text-warn md:max-lg:hidden">{history === "at-mark" ? `no ${kind === "index" ? "index" : "DEX"} price` : history === "missing" ? "history delayed" : "no history"}</span>}
      </button>
      {open && (
        <div role="note" data-testid="chart-key-about" className="fixed right-4 z-40 mt-1 w-[min(80vw,340px)] translate-y-[calc(50%+14px)] rounded-panel border border-line-strong bg-raised p-3 text-body text-ink">
          {ABOUT[shows]}{still && shows !== "mark" ? " The mark has not been updated for some minutes." : ""}{WITHOUT[history]}
        </div>
      )}
    </div>
  );
};
