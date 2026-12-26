"use client";

/**
 * The trade page before its code is there: the bar and the boxes where the real ones will be. The <head> script writes the market's name and its price on chain into the bar as soon as the
 * page file has arrived (lib/engine/snapshot.ts), so there is a price to read in the first half second. It is in every page's first code, so it takes nothing of the engine with it.
 */
import type { FC } from "react";
import { paintEarly } from "@/lib/engine/early-paint";

/** React leaves what the script wrote alone (the inner HTML never changes), and a frame drawn anew asks for it again before it is shown */
const Early: FC<{ what: "n" | "p"; className: string }> = ({ what, className }) => (
  <span ref={paintEarly} data-early={what} data-testid={what === "n" ? "lean-early-name" : "lean-early-price"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: "" }} className={className} style={{ fontFamily: "var(--font-mono)" }} />
);

export const TradeFrame: FC = () => (
  <div data-testid="lean-trade-loading" aria-busy="true">
    <div className="flex flex-col gap-2 border-b border-[var(--border)] bg-[var(--bg)] px-4 py-2 lg:px-6 xl:flex-row xl:items-center xl:gap-5 xl:py-3">
      <div className="flex min-w-0 items-center gap-3 md:gap-5 xl:shrink-0">
        <span className="flex items-center gap-2 px-1 py-1 text-[15px] font-bold text-[var(--text)]">
          <i aria-hidden="true" className="h-6 w-6 shrink-0 animate-pulse rounded-full bg-[var(--panel-bg)]" />
          <Early what="n" className="min-w-10 max-w-[34vw] truncate md:max-w-[260px]" />
        </span>
        <span className="flex flex-col leading-tight">
          <Early what="p" className="min-h-6 text-base font-bold tabular-nums text-[var(--text-secondary)] md:min-h-8 md:text-2xl" />
          <span className="text-[10px] text-[var(--text-dim)]">connecting</span>
        </span>
      </div>
      <div className="h-8 xl:hidden" />
    </div>
    <div className="animate-pulse px-2 pt-2 lg:px-6">
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_340px]"><div className="h-[clamp(400px,64dvh,860px)] border border-[var(--border)] bg-[var(--panel-bg)]" /><div className="hidden border border-[var(--border)] bg-[var(--panel-bg)] lg:block" /></div>
    </div>
  </div>
);
/** the same while the page's own code is on its way */
export const TradeFramePage: FC = () => <div className="mx-auto min-h-[calc(100dvh-48px)] max-w-[1920px] pb-24 md:pb-6"><TradeFrame /></div>;
