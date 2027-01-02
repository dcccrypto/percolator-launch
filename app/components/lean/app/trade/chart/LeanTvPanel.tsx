"use client";

/**
 * The chart panel with TradingView. The page's own row stands over it (bar sizes, indicators, what the prices are) and the library's drawing tools at its left; one press opens the full screen
 * with every tool of the library: layouts, the long list of bar sizes. On a phone the row is in the tabs above and the chart is alone.
 */
import { useEffect, useRef, useState, type FC, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLockBodyScroll } from "@/hooks/useLockBodyScroll";
import { LiqEdgeChip } from "@/components/trade/LiqEdgeChip";
import { chartStands } from "@/lib/chart-first";
import type { ChartDataProvider } from "@/lib/tv/data/provider";
import type { LiqEdge } from "@/lib/tv/liqEdge";
import type { DesiredLines } from "@/lib/tv/positionLines";
import type { TvMark } from "@/lib/tv/types";
import { Button, IconButton } from "../../../kit";
import { PHONE, useMedia } from "../../terminal/kept";
import { ChartBar } from "./ChartBar";
import { ChartPicture } from "./ChartPicture";
import { LeanTvChart, type LeanTvHandle } from "./LeanTvChart";
import { useSize } from "./sizes";

interface Props { slab: string; mint: string | null; provider: ChartDataProvider; lines: DesiredLines; marks: readonly TvMark[]; head: ReactNode; foot: ReactNode; /** only the mark can be shown: the chart is made anew so that its title says so */ atMark: boolean; onFailure(reason: string): void; /** the chart is drawn */ onStands?(): void }

const Sheet: FC<Props & { onClose(): void }> = ({ slab, provider, lines, marks, head, atMark, onClose, onFailure }) => {
  const [off, setOff] = useState<{ edge: LiqEdge; price: number | null }>({ edge: null, price: null });
  useLockBodyScroll();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onClose]);
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Full-screen chart" data-testid="chart-sheet" className="fixed inset-0 z-[100] flex h-[100dvh] flex-col bg-panel">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <div className="flex min-w-0 items-center gap-2">{head}<LiqEdgeChip edge={off.edge} price={off.price} /></div>
        <IconButton icon="close" label="Close full-screen chart" className="ml-auto" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1"><LeanTvChart key={String(atMark)} slab={slab} provider={provider} lines={lines} marks={marks} mode="fullscreen" onLiqEdge={(edge, price) => setOff({ edge, price })} onFailure={onFailure} className="h-full w-full" /></div>
    </div>,
    document.body,
  );
};

export const LeanTvPanel: FC<Props> = (p) => {
  const mode = useMedia(PHONE) ? "compact" : "terminal", { size } = useSize();
  const [ready, setReady] = useState(false), [full, setFull] = useState(false);
  /** a new number mounts a new chart: after the sheet (it reads the layout the sheet saved) and after a failed history read */
  const [round, setRound] = useState(0);
  const [off, setOff] = useState<{ edge: LiqEdge; price: number | null }>({ edge: null, price: null });
  const [failed, setFailed] = useState(false);
  const handle = useRef<LeanTvHandle | null>(null);
  useEffect(() => setReady(false), [mode, round, p.atMark]);
  // the size is chosen in the row over the chart, or on a phone beside the tabs: either way the chart follows
  useEffect(() => { if (ready) handle.current?.setResolution(size); }, [ready, size]);
  const close = () => { setFull(false); setRound((r) => r + 1); }, edge = <LiqEdgeChip edge={off.edge} price={off.price} />;
  return (
    <div data-testid="lean-chart" data-engine="tv" className="relative flex h-full min-h-0 flex-col overflow-hidden bg-panel md:rounded-panel">
      <ChartBar head={p.head} edge={edge} ready={ready} onIndicators={() => handle.current?.indicators()} onFull={() => setFull(true)} />
      {mode === "compact" ? <div className="flex h-7 shrink-0 items-center justify-between gap-2 px-3">{p.head}<span className="flex items-center gap-2">{edge}<IconButton icon="out" size="s" label="Full-screen chart with drawing tools and indicators" data-testid="chart-expand" onClick={() => setFull(true)} /></span></div> : null}
      <div className="relative min-h-0 flex-1 overflow-hidden [contain:paint]">
        {full ? null : (
          <LeanTvChart key={`${mode}:${round}:${p.atMark}`} slab={p.slab} provider={p.provider} lines={p.lines} marks={p.marks} mode={mode} handleRef={handle} onFailure={p.onFailure}
            onReady={() => { setReady(true); chartStands(); p.onStands?.(); }} onLiqEdge={(edge, price) => setOff({ edge, price })} onDataError={(e) => setFailed(e !== null)} className="h-full w-full" />
        )}
        {!ready && !full && <ChartPicture mint={p.mint} slab={p.slab} />}
        {failed && (
          <div role="alert" data-testid="chart-data-error" className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-panel/85 text-soft">
            <span>Price history could not be loaded</span>
            <Button size="s" onClick={() => { setFailed(false); setRound((r) => r + 1); }}>Retry</Button>
          </div>
        )}
      </div>
      {p.foot}
      {full && <Sheet {...p} onClose={close} />}
    </div>
  );
};
