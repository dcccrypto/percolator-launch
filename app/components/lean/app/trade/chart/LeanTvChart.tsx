"use client";

/**
 * One TradingView Advanced Charts widget for one Lean market. The library's own tools (drawings, indicators, intervals, layouts, full screen) are what the trader uses;
 * layouts save themselves per market in this browser. The app adds the data (lib/tv/lean/provider.ts) and the locked level lines (lines.ts).
 * `onFailure` is called once when the library cannot be shown: the caller draws the plain chart instead.
 */
import { useContext, useEffect, useMemo, useRef, useState, type FC, type MutableRefObject } from "react";
import { DARK_THEME, LIGHT_THEME, useChartTheme, type ChartTheme } from "@/hooks/useChartTheme";
import { TV_READY_TIMEOUT_MS } from "@/lib/tv/config";
import type { ChartDataProvider } from "@/lib/tv/data/provider";
import { createTvDatafeed } from "@/lib/tv/datafeed";
import { loadTradingView, TvLoadError } from "@/lib/tv/loadLibrary";
import { PositionLines, type DesiredLines } from "@/lib/tv/positionLines";
import { LocalStorageSaveLoadAdapter, createSettingsAdapter, loadSlabLayout, safeStorage, saveSlabLayout, type KeyValueStorage } from "@/lib/tv/saveLoadAdapter";
import { leanChartOverrides, type SiteThemeName } from "@/lib/tv/theme";
import type { TvMark, TvResolution, TvWidget } from "@/lib/tv/types";
import { INTERVAL_KEY } from "./sizes";
import { axisHeld, besideRuler, fingerOn, sayPointed, sayRange } from "./range";
import { layoutOf, plainScale, readRange, tvAxis } from "./tv-axis";
import { keep } from "../../terminal/kept";
import { Low } from "../Stage";
import { DEFAULT_INTERVAL, buildWidgetOptions, chartTimezone, type TvLayoutMode } from "@/lib/tv/widgetOptions";

/** px, as wide as the library's price axis gets: the chart is wider by that from its first picture, so that no second axis is ever beside the ruler; measured as soon as it is there */
const AXIS = 100;

export interface LeanTvHandle { setResolution(resolution: TvResolution): void; /** the library's own list of indicators */ indicators(): void }

const siteTheme = (): SiteThemeName => (document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark");
const browserStorage = (): KeyValueStorage => { try { return safeStorage(window.localStorage); } catch { return safeStorage(null); } };
const userZone = (): string | undefined => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return undefined; } };

/** beside the ruler the lines across go: the library puts them at other prices than the ruler its ticks */
const looks = (t: ChartTheme, mode: TvLayoutMode) => ({ ...leanChartOverrides(t), "paneProperties.gridLinesMode": "both", ...(mode === "fullscreen" ? {} : { "paneProperties.gridLinesMode": "vert", /* the arrow of the ruler is the price now */ "mainSeriesProperties.showPriceLine": false, /* no candle is seen through the numbers */ "paneProperties.legendProperties.showBackground": true, "paneProperties.legendProperties.backgroundTransparency": 0 }) });

export const LeanTvChart: FC<{
  slab: string;
  provider: ChartDataProvider;
  lines: DesiredLines;
  /** the mark is not where the price is (range.ts, markApart) */
  apart?: boolean;
  marks?: readonly TvMark[];
  mode: TvLayoutMode;
  onFailure(reason: string): void;
  onReady?(): void;
  onInterval?(resolution: TvResolution): void;
  onDataError?(message: string | null): void;
  handleRef?: MutableRefObject<LeanTvHandle | null>;
  className?: string;
}> = (props) => {
  const { slab, provider, mode, className, handleRef } = props, beside = mode !== "fullscreen";
  const theme = useChartTheme(), lines = useMemo(() => (beside ? besideRuler(props.lines, theme, !!props.apart) : props.lines), [beside, props.lines, props.apart, theme]);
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
      const ok = await Promise.race([w.chartReady().then(() => true, () => false), new Promise<boolean>((r) => { late = setTimeout(() => r(false), TV_READY_TIMEOUT_MS); })]);
      clearTimeout(late);
      if (dead) return;
      if (!ok) { fail("ready-timeout"); return; }
      const chart = w.activeChart();
      try { w.applyOverrides(looks(latest.current.theme, mode)); } catch { /* colours only */ }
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
    };
  // theme.bg: a light/dark switch makes the chart anew. The library's own change of theme leaves its side and bottom bars in the old colour
  }, [slab, mode, provider, theme.bg]); // eslint-disable-line react-hooks/exhaustive-deps

  // little room (an order is written under it on a phone): the candles without their numbers
  const low = useContext(Low);
  useEffect(() => { if (ready && beside) try { widgetRef.current?.applyOverrides({ "paneProperties.legendProperties.showSeriesOHLC": !low, "paneProperties.legendProperties.showStudyTitles": !low }); } catch { /* a legend only */ } }, [ready, low, beside]);
  useEffect(() => { if (ready) drawn.current?.sync(lines); }, [ready, lines]);
  // a new fill: the library asks for its signs only when it is told to
  const signs = (props.marks ?? []).map((m) => m.id).join();
  useEffect(() => { if (ready) try { const c = widgetRef.current?.activeChart(); c?.clearMarks?.(); c?.refreshMarks?.(); } catch { /* chart gone */ } }, [ready, signs]);

  useEffect(() => {
    if (!ready) return;
    // a slow timer puts back a line that could not be drawn (no bars yet) or that a loaded layout or "remove drawings" took away
    const id = setInterval(() => { drawn.current?.sync(latest.current.lines); volume.current?.(); }, 500);
    return () => clearInterval(id);
  }, [ready]);

  // the ruler beside the chart. The price axis has no event for a pan or zoom: it is read with every frame while a pointer is on the chart or on the ruler, else twice a second
  const [axisWidth, setAxisWidth] = useState(AXIS);
  useEffect(() => {
    const el = box.current;
    if (!ready || !beside || !el) return;
    const me = {}, w = () => widgetRef.current, axis = tvAxis(w);
    let dead = false, over = false, until = 0, frame = 0, place = layoutOf(el);
    const measure = () => { place = layoutOf(el); if (place.axis > 0) setAxisWidth(place.axis); }, look = () => sayRange(me, readRange(w(), el, place.offset), axis);
    const run = () => { frame = 0; if (dead) return; look(); if (over || axisHeld() || performance.now() < until) frame = requestAnimationFrame(run); }, wake = (ms = 700) => { until = performance.now() + ms; if (!frame) frame = requestAnimationFrame(run); };
    // the library's page is a frame of its own: here is only heard that the pointer goes in and out
    const enter = () => { over = true; wake(); }, leave = () => { over = false; wake(); sayPointed(null); }, touch = () => wake(3_000);
    el.addEventListener("pointerenter", enter); el.addEventListener("pointerleave", leave);
    let inside: Document | null = null, lift = () => {}; try { inside = el.querySelector("iframe")?.contentDocument ?? null; for (const n of ["touchstart", "touchmove"]) inside?.addEventListener(n, touch, { passive: true }); if (inside) lift = fingerOn(inside, () => place.offset); } catch { /* another origin */ }
    let cross: { unsubscribe(o: object | null, f: (p: { price?: number }) => void): void } | undefined; const point = (p: { price?: number }) => sayPointed(over ? p.price ?? null : null);
    try { const c = (w()?.activeChart() as { crossHairMoved?(): { subscribe(o: object | null, f: typeof point): void; unsubscribe(o: object | null, f: typeof point): void } } | undefined)?.crossHairMoved?.(); c?.subscribe(null, point); cross = c; } catch { /* an older library */ }
    plainScale(w()); measure(); look();
    const slow = setInterval(() => { plainScale(w()); measure(); if (axisHeld()) wake(); look(); }, 500), sized = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => { measure(); wake(); }); sized?.observe(el);
    return () => { dead = true; cancelAnimationFrame(frame); clearInterval(slow); sized?.disconnect(); el.removeEventListener("pointerenter", enter); el.removeEventListener("pointerleave", leave); try { lift(); for (const n of ["touchstart", "touchmove"]) inside?.removeEventListener(n, touch); cross?.unsubscribe(null, point); } catch { /* chart gone */ } sayRange(me, null); };
  }, [ready, beside]);

  // colours that are not the site's light or dark as a whole (the up and down colours) follow without a new chart
  useEffect(() => {
    if (ready) try { widgetRef.current?.applyOverrides(looks(theme, mode)); } catch { /* widget gone */ }
  }, [theme, ready, mode]);

  return <div ref={box} data-testid="tv-chart" data-ready={ready || undefined} className={className} style={{ background: "var(--panel-bg)", ...(beside ? { width: `calc(100% + ${axisWidth}px)` } : {}) }} />;
};
