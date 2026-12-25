"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { useChartTheme } from "@/hooks/useChartTheme";
import { leanLines } from "@/lib/tv/lean/lines";
import { restingLines } from "@/lib/tv/lean/resting-lines";
import { RESOLUTION_SECONDS, type ChartDataProvider } from "@/lib/tv/data/provider";
import { OpenOrdersPanel } from "@/components/lean/addons/resting/OpenOrdersPanel";
import { TpSlDialog } from "@/components/lean/addons/resting/TpSlDialog";
import { LimitSection, ModeSwitch, useAttach } from "@/components/lean/addons/resting/TicketResting";
import { STATES, fixtureView } from "./fixtures";

const PlainChart = dynamic(() => import("@/components/lean/app/trade/chart/LeanPlainChart").then((m) => m.LeanPlainChart), { ssr: false });
/** candles of a market at $29.50 made here (nothing is read from the net): the shot must not depend on an exchange */
const provider: ChartDataProvider = {
  id: "preview",
  resolveSymbol: async (slab) => ({ slab, symbol: "NEET", description: "preview", referencePrice: 29.5, hasVolume: false }),
  getBars: async (req) => {
    const n = 200, step = RESOLUTION_SECONDS[req.resolution], end = Math.floor(req.toSec / step) * step; let c = 28.2;
    const bars = Array.from({ length: n }, (_, i) => { const o = c, w = Math.sin(i / 7) * 0.25 + Math.sin(i / 3.1) * 0.12; c = Math.max(24.5, o + w + (29.5 - o) * 0.02); return { timeSec: end - (n - i) * step, open: o, high: Math.max(o, c) + 0.18, low: Math.min(o, c) - 0.18, close: c, volume: 0 }; });
    return { bars, noMoreHistory: true, source: "percolator" };
  },
  subscribeBars: () => () => {},
  searchSymbols: async () => [],
};
/** the real fallback chart with the lines of the fixture's orders, drawn by the same code as on the trade page */
function ChartPart({ lines }: { lines: ReturnType<typeof fixtureView>["lines"] }) {
  const theme = useChartTheme();
  const drawn = useMemo(() => ({ ...leanLines({ mark: 29_500_000n, stale: false, entry: 30_000_000n, liq: 24_000_000n, close: null }, 1n, "dex", theme), ...restingLines(lines, 1n, theme) }), [lines, theme]);
  return <section data-testid="preview-chart" className="h-[460px] border border-[var(--border)]"><PlainChart slab="preview-chart" provider={provider} lines={drawn} head={null} foot={null} /></section>;
}
const usd = (n: number) => BigInt(Math.round(n * 1e6));
function Ticket({ rest }: { rest: ReturnType<typeof fixtureView> }) {
  const [mode, setMode] = useState<"market" | "limit">("limit"), a = useAttach(rest, true);
  return (
    <section data-testid="preview-ticket" className="w-full max-w-[340px] border border-[var(--border)] bg-[var(--panel-bg)] p-3.5">
      <ModeSwitch mode={mode} setMode={setMode} />
      <div className="mb-3 flex gap-1"><span className="flex-1 border border-[var(--long)] py-2.5 text-center text-[12px] font-bold uppercase text-[var(--long)]">Long</span><span className="flex-1 border border-[var(--border)] py-2.5 text-center text-[12px] font-bold uppercase text-[var(--text-secondary)]">Short</span></div>
      {mode === "limit" ? <LimitSection rest={rest} buys asset="NEET" /> : <><p className="text-[12px] text-[var(--text-secondary)]">Market order form (the real one is SeatTicket).</p>{a.fold}</>}
    </section>
  );
}

export function RestingPreview({ state, part, stop, take }: { state: string; part: string; stop?: string; take?: string }) {
  const [said, setSaid] = useState(""), rest = fixtureView(state, setSaid);
  const show = (p: string) => part === "all" || part === p;
  return (
    <main className="mx-auto max-w-[1100px] space-y-4 bg-[var(--bg)] p-2 sm:p-4" data-testid="dev-preview-resting" data-state={state}>
      <p className="text-[11px] uppercase tracking-[0.1em] text-[var(--text-secondary)]">state: {STATES[state]?.why ?? state}{said ? ` · last answer: ${said}` : ""}</p>
      {show("panel") && <section className="border border-[var(--border)] bg-[var(--panel-bg)]"><div className="border-b border-[var(--border)] px-4 py-2.5 text-[11px] font-medium">Orders ({rest.count})</div><div className="pt-3"><OpenOrdersPanel rest={rest} asset="NEET" connected /></div></section>}
      {show("ticket") && <Ticket rest={rest} />}
      {part === "chart" && <ChartPart lines={rest.lines} />}
      {part === "dialog" && <TpSlDialog rest={rest} asset="NEET" position={{ holding: "long", size: usd(10), entry: usd(30) }} onClose={() => {}} initial={{ ...(stop ? { stop } : {}), ...(take ? { take } : {}) }} />}
    </main>
  );
}
