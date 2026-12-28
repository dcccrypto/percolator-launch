"use client";

/** The panel under the chart. Every tab stays mounted (hidden), so that a switch is instant and nothing is asked for twice. Its height is the person's and is kept. */
import { useCallback, useRef, useState, type FC, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from "react";
import { indexerUrl } from "@/components/lean/HistoryPanel";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { Figure, Tabs, type Option } from "../../kit";
import { beforeFunding } from "../PositionCells";
import { useKept } from "./kept";
import { Positions, openProfit, type OpenPositions } from "./Positions";
import { Liquidations, MINE, Trades } from "./Trades";

export type DockTab = "positions" | "trades" | "mine" | "liquidations" | "info";
export const Dock: FC<{ it: MarketItem; d: SeatDesk; p: OpenPositions; wallet: string | null; onClose: () => void; /** a market that is still being set up: what is missing stands here first */ info?: ReactNode }> = ({ it, d, p, wallet, onClose, info }) => {
  const key = it.address.toBase58(), [tab, setTab] = useState<DockTab>(info ? "info" : "positions"), count = p.rows?.length ?? 0, indexer = !!indexerUrl(), sum = openProfit(p.rows);
  const tabs: Option<DockTab>[] = [
    { id: "positions", label: "Positions", count, testid: "lean-tab-positions" },
    ...(indexer ? [{ id: "trades", label: "Trades", testid: "lean-tab-trades", hint: "Everybody's, in this market" } as const] : []),
    ...(indexer && wallet ? [{ id: "mine", label: "Your history", testid: "lean-tab-mine" } as const] : []),
    { id: "liquidations", label: "Liquidations", testid: "lean-tab-liquidations" },
    ...(info ? [{ id: "info", label: "Market info", testid: "lean-tab-info" } as const] : []),
  ];
  const cur = tabs.some((t) => t.id === tab) ? tab : "positions";
  const body: Record<DockTab, () => ReactNode> = {
    positions: () => <Positions p={p} market={key} d={d} onClose={onClose} />,
    trades: () => <Trades market={key} limit={50} testid="lean-market-trades" />,
    mine: () => <Trades trader={wallet} limit={MINE} testid="lean-history" />,
    liquidations: () => <Liquidations market={key} />,
    info: () => info,
  };
  return (
    <section id="lean-dock" tabIndex={-1} data-testid="lean-dock" aria-label="Positions and trades" className="flex outline-none h-full min-h-0 flex-col overflow-hidden bg-panel">
      <Tabs tabs={tabs} value={cur} onChange={setTab} label="Positions and trades" panel={`lean-panel-${cur}`} right={count ? <><span className="max-lg:sr-only">Open profit{p.rows?.some(beforeFunding) ? " before funding" : ""} </span><Figure kind="money" signed v={sum} testid="lean-open-profit" /></> : undefined} />
      {tabs.map((t) => <div key={t.id} role="tabpanel" id={`lean-panel-${t.id}`} hidden={cur !== t.id} className="min-h-0 flex-1 overflow-auto overscroll-contain [scrollbar-width:thin]">{body[t.id]()}</div>)}
    </section>
  );
};

const LEAST = 116, USUAL = 208, CHART = 220;
/** the line between the chart and the panel: drawn with the mouse, moved with the arrow keys, twice pressed it goes back */
export function useDockHeight(box: RefObject<HTMLElement | null>): { height: number; handle: ReactNode } {
  const [kept, set] = useKept("perc:dock", (t) => /^\d{2,4}$/.test(t)), height = Math.max(LEAST, kept ? Number(kept) : USUAL), from = useRef<{ y: number; h: number } | null>(null), [drag, setDrag] = useState(false);
  const most = useCallback(() => Math.max(LEAST, (box.current?.clientHeight ?? 800) - 60 - CHART), [box]);
  const to = (h: number) => set(String(Math.round(Math.min(most(), Math.max(LEAST, h)))));
  const key = (e: KeyboardEvent) => { const by = e.key === "ArrowUp" ? 24 : e.key === "ArrowDown" ? -24 : 0; if (by) { e.preventDefault(); to(height + by); } else if (e.key === "Home") { e.preventDefault(); set(null); } };
  const down = (e: PointerEvent<HTMLElement>) => { e.currentTarget.setPointerCapture?.(e.pointerId); from.current = { y: e.clientY, h: Math.min(height, most()) }; setDrag(true); };
  const move = (e: PointerEvent) => { if (from.current) to(from.current.h + from.current.y - e.clientY); };
  const up = () => { from.current = null; setDrag(false); };
  return { height, handle: (
    <div role="separator" tabIndex={0} aria-orientation="horizontal" aria-label="Height of the panel under the chart" aria-valuenow={height} aria-valuemin={LEAST} data-testid="dock-handle" title="Draw to change the height. Press twice to go back" onKeyDown={key} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={() => set(null)}
      className={`relative z-10 h-px shrink-0 cursor-row-resize touch-none outline-none transition-colors duration-[120ms] before:absolute before:inset-x-0 before:-inset-y-1.5 before:content-[''] hover:bg-act focus-visible:bg-act ${drag ? "bg-act" : ""}`} />
  ) };
}
