"use client";

/**
 * One TradingView Advanced Charts widget for one Lean market. The library's own tools (drawings, indicators, intervals, layouts, full screen) are what the trader uses;
 * layouts save themselves per market in this browser. The app adds the data (lib/tv/lean/provider.ts) and the locked level lines (lines.ts).
 * `onFailure` is called once when the library cannot be shown: the caller draws the plain chart instead.
 */
import { useCallback, useEffect, useRef, useState, type FC, type MutableRefObject } from "react";
import { DARK_THEME, LIGHT_THEME, useChartTheme } from "@/hooks/useChartTheme";
import { libraryHere } from "@/lib/tv/ahead";
import { TV_READY_TIMEOUT_MS } from "@/lib/tv/config";
import type { ChartDataProvider } from "@/lib/tv/data/provider";
import { createTvDatafeed } from "@/lib/tv/datafeed";
import { liqEdgeFromRange, type LiqEdge } from "@/lib/tv/liqEdge";
import { loadTradingView, TvLoadError } from "@/lib/tv/loadLibrary";
import { PositionLines, type DesiredLines } from "@/lib/tv/positionLines";
import { LocalStorageSaveLoadAdapter, createSettingsAdapter, loadSlabLayout, safeStorage, saveSlabLayout, type KeyValueStorage } from "@/lib/tv/saveLoadAdapter";
import { leanChartOverrides, type SiteThemeName } from "@/lib/tv/theme";
import type { TvMark, TvResolution, TvWidget } from "@/lib/tv/types";
import { INTERVAL_KEY } from "./sizes";
import { keep } from "../../terminal/kept";
import { DEFAULT_INTERVAL, buildWidgetOptions, chartTimezone, type TvLayoutMode } from "@/lib/tv/widgetOptions";

export interface LeanTvHandle { setResolution(resolution: TvResolution): void; /** the library's own list of indicators */ indicators(): void }

const siteTheme = (): SiteThemeName => (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
const browserStorage = (): KeyValueStorage => { try { return safeStorage(window.localStorage); } catch { return safeStorage(null); } };
const userZone = (): string | undefined => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

export const LeanTvChart: FC<{
  slab: string;
  provider: ChartDataProvider;
  lines: DesiredLines;
  marks?: readonly TvMark[];
  mode: TvLayoutMode;
  onFailure(reason: string): void;
  onReady?(): void;
  onInterval?(resolution: TvResolution): void;
  onLiqEdge?(edge: LiqEdge, price: number | null): void;
  onDataError?(message: string | null): void;
  handleRef?: MutableRefObject<LeanTvHandle | null>;
  className?: string;
}> = (props) => {
  const { slab, provider, lines, mode, className, handleRef } = props;
  const theme = useChartTheme();
  const box = useRef<HTMLDivElement>(null), widgetRef = useRef<TvWidget | null>(null), drawn = useRef<PositionLines | null>(null), volume = useRef<(() => void) | null>(null);
  const [ready, setReady] = useState(false);
  const latest = useRef({ props, lines, theme });
  latest.current = { props, lines, theme };

  useEffect(() => {
    let dead = false, widget: TvWidget | null = null;
    const undo: Array<() => void> = [], storage = browserStorage();
    const fail = (reason: string) => {
      if (dead) return;
      dead = true;
      try { widget?.remove(); } catch { /* already gone */ }
      widget = null; widgetRef.current = null;
      latest.current.props.onFailure(reason);
    };
    void (async () => {
      let TV;
      try { TV = await loadTradingView(); } catch (e) { fail(e instanceof TvLoadError ? `load-${e.reason}` : "load-error"); return; }
      if (dead) return;
      // one limit for the wait and the chart together
      const until = Date.now() + TV_READY_TIMEOUT_MS;
      await libraryHere(TV_READY_TIMEOUT_MS);
      if (dead) return;
      const saveLoad = new LocalStorageSaveLoadAdapter(storage), saved = await loadSlabLayout(saveLoad, slab), container = box.current;
      if (dead || !container) return;
      const themeName = siteTheme();
      const datafeed = createTvDatafeed(provider, {
        onResetRequested: () => { try { widgetRef.current?.activeChart().resetData(); } catch { /* chart gone */ } },
        marks: () => latest.current.props.marks ?? [],
        onBarsLoaded: () => latest.current.props.onDataError?.(null),
        onError: (_where, e) => latest.current.props.onDataError?.(e instanceof Error ? e.message : String(e)),
      });
      try {
        widget = new TV.widget(buildWidgetOptions({
          container, datafeed, slab, interval: storage.getItem(INTERVAL_KEY) ?? DEFAULT_INTERVAL, themeName, dark: DARK_THEME, light: LIGHT_THEME, mode, saveLoad,
          settings: createSettingsAdapter(storage), savedData: saved, timezone: chartTimezone(userZone()), debug: false, layouts: mode !== "compact",
        }));
      } catch { fail("construct"); return; }
      widgetRef.current = widget;
      // a debugging and testing handle, never in a production build unless asked for in this browser
      if (storage.getItem("perc:tv:debug") === "1") (window as { __percTvWidget?: TvWidget }).__percTvWidget = widget;
      const w = widget;
      let late: ReturnType<typeof setTimeout> | undefined;
      const ok = await Promise.race([w.chartReady().then(() => true, () => false), new Promise<boolean>((r) => { late = setTimeout(() => r(false), until - Date.now()); })]);
      clearTimeout(late);
      if (dead) return;
      if (!ok) { fail("ready-timeout"); return; }
      const chart = w.activeChart();
      try { w.applyOverrides(leanChartOverrides(latest.current.theme)); } catch { /* colours only */ }
      // the volume of the newest bar has only just begun and reads like "no trade": the bars say it, a number does not stand in the legend. Full screen has it
      const legend = () => { if (!dead) try { for (const s of chart.getAllStudies()) if (s.name === "Volume") chart.getStudyById?.(s.id).applyOverrides({ showLegendValues: mode === "fullscreen" }); } catch { /* a legend only */ } };
      // the volume may be added only once the bars are there, and on a first load after the last of these events: the slow timer below looks a few times more
      const told = new Map<string, number>();
      volume.current = () => { try { for (const s of chart.getAllStudies()) { const n = told.get(String(s.id)) ?? 0; if (s.name === "Volume" && n < 6) { told.set(String(s.id), n + 1); legend(); } } } catch { /* a legend only */ } };
      legend(); void chart.dataReady?.(legend);
      const loaded = chart.onDataLoaded?.(); loaded?.subscribe(null, legend);
      undo.push(() => { try { loaded?.unsubscribe(null, legend); } catch { /* widget gone */ } });
      const save = () => { w.save().then((state) => saveSlabLayout(saveLoad, slab, chart.symbol(), chart.resolution(), state), () => { /* not saved this time */ }); };
      w.subscribe("onAutoSaveNeeded", save);
      undo.push(() => { try { w.unsubscribe("onAutoSaveNeeded", save); } catch { /* widget gone */ } });
      const changed = (res: TvResolution) => { keep(INTERVAL_KEY, res); latest.current.props.onInterval?.(res); };
      const sub = chart.onIntervalChanged();
      sub.subscribe(null, changed);
      undo.push(() => { try { sub.unsubscribe(null, changed); } catch { /* widget gone */ } });
      // one bar size for all markets: a layout saved for this one may still hold an older choice
      const chosen = storage.getItem(INTERVAL_KEY);
      if (chosen && chart.resolution() !== chosen) chart.setResolution(chosen).catch(() => { /* not offered */ });
      latest.current.props.onInterval?.(chosen ?? chart.resolution());
      if (handleRef) {
        handleRef.current = { setResolution: (res) => { chart.setResolution(res).catch(() => { /* not offered */ }); }, indicators: () => { try { chart.executeActionById?.("insertIndicator"); } catch { /* not offered */ } } };
        undo.push(() => { handleRef.current = null; });
      }
      drawn.current = new PositionLines(() => { try { return widgetRef.current?.activeChart() ?? null; } catch { return null; } });
      setReady(true);
      latest.current.props.onReady?.();
    })();
    return () => {
      dead = true;
      for (const u of undo) u();
      drawn.current?.dispose(); drawn.current = null; volume.current = null;
      try { widget?.remove(); } catch { /* already gone */ }
      widgetRef.current = null;
      setReady(false);
      latest.current.props.onLiqEdge?.(null, null);
    };
  // theme.bg: a light/dark switch makes the chart anew. The library's own change of theme leaves its side and bottom bars in the old colour
  }, [slab, mode, provider, theme.bg]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { if (ready) drawn.current?.sync(lines); }, [ready, lines]);
  // a new fill: the library asks for its signs only when it is told to
  const signs = (props.marks ?? []).map((m) => m.id).join();
  useEffect(() => { if (ready) try { const c = widgetRef.current?.activeChart(); c?.clearMarks?.(); c?.refreshMarks?.(); } catch { /* chart gone */ } }, [ready, signs]);

  // the price axis has no event for a pan or zoom: whether the liquidation line is still in view is read on a slow timer
  const edge = useRef<string>("");
  const lookLiq = useCallback(() => {
    const liq = latest.current.lines.liq?.price ?? null;
    let side: LiqEdge = null;
    try { side = liqEdgeFromRange(liq, widgetRef.current?.activeChart().getPanes?.()[0]?.getMainSourcePriceScale()?.getVisiblePriceRange() ?? null); } catch { /* not laid out */ }
    const key = side ? `${side}:${liq}` : "";
    if (key !== edge.current) { edge.current = key; latest.current.props.onLiqEdge?.(side, side ? liq : null); }
  }, []);
  useEffect(() => {
    if (!ready) return;
    edge.current = "";
    lookLiq();
    // the same slow timer puts back a line that could not be drawn (no bars yet) or that a loaded layout or "remove drawings" took away
    const id = setInterval(() => { drawn.current?.sync(latest.current.lines); volume.current?.(); lookLiq(); }, 500);
    return () => clearInterval(id);
  }, [ready, lookLiq]);

  // colours that are not the site's light or dark as a whole (the up and down colours) follow without a new chart
  useEffect(() => {
    if (ready) try { widgetRef.current?.applyOverrides(leanChartOverrides(theme)); } catch { /* widget gone */ }
  }, [theme, ready]);

  return <div ref={box} data-testid="tv-chart" data-ready={ready || undefined} className={className} style={{ background: "var(--panel-bg)" }} />;
};
