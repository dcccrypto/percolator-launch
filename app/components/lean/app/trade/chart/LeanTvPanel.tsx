"use client";

/**
 * The chart panel with TradingView. Wide screens: the library's full interface. Phones: its toolbars do not fit (it wants 500 px), so the bar sizes are a row of ours and
 * one press opens the full screen with every tool. The library's own full screen button is used where the browser has full screen for a page element.
 */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useIsLargeScreen } from "@/hooks/useIsLargeScreen";
import { useLockBodyScroll } from "@/hooks/useLockBodyScroll";
import { LiqEdgeChip } from "@/components/trade/LiqEdgeChip";
import type { ChartDataProvider } from "@/lib/tv/data/provider";
import type { LiqEdge } from "@/lib/tv/liqEdge";
import type { DesiredLines } from "@/lib/tv/positionLines";
import type { TvResolution } from "@/lib/tv/types";
import { LeanTvChart, type LeanTvHandle } from "./LeanTvChart";

export const PHONE_SIZES: ReadonlyArray<{ label: string; res: TvResolution }> = [
  { label: "1m", res: "1" }, { label: "5m", res: "5" }, { label: "15m", res: "15" }, { label: "1h", res: "60" }, { label: "4h", res: "240" }, { label: "1d", res: "1D" },
];
const button = "flex h-7 items-center justify-center border border-[var(--border)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] hover:text-[var(--text)] pointer-coarse:h-9";

interface Props { slab: string; provider: ChartDataProvider; lines: DesiredLines; head: ReactNode; foot: ReactNode; /** only the mark can be shown: the chart is made anew so that its title says so */ atMark: boolean; onFailure(reason: string): void }

const Sheet: FC<Props & { onClose(): void }> = ({ slab, provider, lines, head, atMark, onClose, onFailure }) => {
  const [off, setOff] = useState<{ edge: LiqEdge; price: number | null }>({ edge: null, price: null });
  useLockBodyScroll();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Full-screen chart" data-testid="chart-sheet" className="fixed inset-0 z-[100] flex h-[100dvh] flex-col bg-[var(--panel-bg)]">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--border)] px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-2">{head}<LiqEdgeChip edge={off.edge} price={off.price} /></div>
        <button type="button" onClick={onClose} aria-label="Close full-screen chart" className={`${button} ml-auto px-3 text-xs`}>Close</button>
      </div>
      <div className="min-h-0 flex-1"><LeanTvChart key={String(atMark)} slab={slab} provider={provider} lines={lines} mode="fullscreen" onLiqEdge={(edge, price) => setOff({ edge, price })} onFailure={onFailure} className="h-full w-full" /></div>
    </div>,
    document.body,
  );
};

export const LeanTvPanel: FC<Props> = (p) => {
  const mode = useIsLargeScreen() ? "desktop" : "compact";
  const [ready, setReady] = useState(false), [size, setSize] = useState<TvResolution | null>(null), [full, setFull] = useState(false);
  /** a new number mounts a new chart: after the sheet (it reads the layout the sheet saved) and after a failed history read */
  const [round, setRound] = useState(0);
  const [off, setOff] = useState<{ edge: LiqEdge; price: number | null }>({ edge: null, price: null });
  const [failed, setFailed] = useState(false);
  const handle = useRef<LeanTvHandle | null>(null);
  useEffect(() => setReady(false), [mode, round, p.atMark]);
  const close = () => { setFull(false); setRound((r) => r + 1); };
  const sheet = full && mode === "compact";
  return (
    <div data-testid="lean-chart" data-engine="tv" className="flex h-full flex-col border border-[var(--border)] bg-[var(--panel-bg)] p-1.5 lg:p-2">
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex min-w-0 items-center gap-2">{p.head}<LiqEdgeChip edge={off.edge} price={off.price} /></div>
        {mode === "compact" && (
          <div className="flex items-center gap-1">
            {PHONE_SIZES.map(({ label, res }) => (
              <button key={res} type="button" data-testid={`chart-size-${label}`} aria-pressed={size === res} disabled={!ready} onClick={() => handle.current?.setResolution(res)}
                className={`h-7 min-w-8 px-1 text-xs pointer-coarse:h-9 ${size === res ? "bg-[var(--accent)]/10 text-[var(--accent)]" : "text-[var(--text-secondary)]"}`}>{label}</button>
            ))}
            <button type="button" data-testid="chart-expand" onClick={() => setFull(true)} aria-label="Full-screen chart with drawing tools and indicators" className={`${button} w-8`}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" /></svg>
            </button>
          </div>
        )}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden [contain:paint]">
        {sheet ? <div className="h-[clamp(220px,28svh,380px)] w-full md:h-[clamp(380px,56svh,620px)]" /> : (
          <LeanTvChart key={`${mode}:${round}:${p.atMark}`} slab={p.slab} provider={p.provider} lines={p.lines} mode={mode} handleRef={handle} onFailure={p.onFailure}
            onReady={() => setReady(true)} onInterval={setSize} onLiqEdge={(edge, price) => setOff({ edge, price })} onDataError={(e) => setFailed(e !== null)}
            className="h-[clamp(220px,28svh,380px)] w-full md:h-[clamp(380px,56svh,620px)] lg:h-full" />
        )}
        {!ready && !sheet && <div role="status" aria-label="Loading chart" className="pointer-events-none absolute inset-0 animate-pulse bg-[var(--panel-bg)]" />}
        {failed && (
          <div role="alert" data-testid="chart-data-error" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[var(--panel-bg)]/85 text-xs text-[var(--text-secondary)]">
            <span>Price history could not be loaded</span>
            <button type="button" onClick={() => { setFailed(false); setRound((r) => r + 1); }} className={`${button} px-3`}>Retry</button>
          </div>
        )}
      </div>
      {p.foot}
      {sheet && <Sheet {...p} onClose={close} />}
    </div>
  );
};
