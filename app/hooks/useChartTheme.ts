"use client";

import { useState, useEffect } from "react";

export interface ChartTheme {
  bg: string;
  textColor: string;
  gridColor: string;
  borderColor: string;
  upColor: string;
  downColor: string;
  volUpColor: string;
  volDownColor: string;
  /** Neutral overlay-line color (the Mark price line before any tick). */
  neutralLine: string;
  /** Entry price overlay line — cyan family, per-theme so it stays legible. */
  entryLine: string;
  /** The live (unsmoothed) DEX price line drawn next to the smoothed Mark. */
  liveLine: string;
}

export const DARK_THEME: ChartTheme = {
  // --panel-bg, --border, --long, --short of globals.css: a canvas cannot read them
  bg: "#0E0F16",
  // Bumped 0.45 → 0.60 for legibility — the axis price/time labels read too
  // faint (effective contrast on the chart bg ~4.3 → ~7.1, matching the
  // brightened --text-secondary in globals.css).
  textColor: "rgba(255,255,255,0.60)",
  // Grid bumped from 0.04 → 0.07 and border from 0.06 → 0.10 — the
  // earlier alphas sat at the very floor of what professional trading
  // UIs use (Bloomberg / TradingView / Binance run grids around 0.06–
  // 0.10) and made the chart blend into the page bg. The new values
  // give the panel a defined edge without competing with the data.
  // Indicator reference lines (RSI 30/70, MACD signal) derive from
  // textColor at ~25% / 75% alpha, which after multiplying through
  // textColor's own 0.60 lands at ~0.15 / ~0.45 effective — still
  // clearly above this 0.07 grid, so the hierarchy holds.
  gridColor: "rgba(255,255,255,0.05)",
  borderColor: "#1D2030",
  // Brand --long/--short (globals.css), not generic Tailwind green/red-500 —
  // candles + volume bars are the single most visible color on the chart,
  // and they were the one surface still off-brand vs. MarketInfoBar /
  // PositionsDock / OrderTicket, which all use these exact tokens (canvas
  // can't read CSS custom properties, so these are the literal hex values).
  upColor: "#14F195",
  downColor: "#FF4D6A",
  volUpColor: "rgba(20,241,149,0.6)",
  volDownColor: "rgba(255,77,106,0.6)",
  neutralLine: "rgba(255,255,255,0.6)",
  entryLine: "#E8E9F0",
  liveLine: "#c084fc",
};

export const LIGHT_THEME: ChartTheme = {
  bg: "#FFFFFF",
  textColor: "rgba(13,14,21,0.65)",
  gridColor: "rgba(0,0,0,0.05)",
  borderColor: "#DCDCE8",
  // Same values as the light-theme --long/--short tokens in globals.css —
  // candles and UI numerals must agree on what "up" green looks like.
  upColor: "#046A4C",
  downColor: "#B91C1C",
  volUpColor: "rgba(4,106,76,0.5)",
  volDownColor: "rgba(185,28,28,0.5)",
  neutralLine: "rgba(13,14,21,0.55)",
  entryLine: "#0D0E15",
  liveLine: "#7C3AED",
};

function getThemeFromDOM(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  const attr = document.documentElement.getAttribute("data-theme");
  return attr === "light" ? "light" : "dark";
}

/** Returns chart colors that update whenever the pco-theme changes. */
export function useChartTheme(): ChartTheme {
  const [colors, setColors] = useState<ChartTheme>(DARK_THEME);

  useEffect(() => {
    // Set initial value
    setColors(getThemeFromDOM() === "light" ? LIGHT_THEME : DARK_THEME);

    // Watch for future theme changes
    const observer = new MutationObserver(() => {
      setColors(getThemeFromDOM() === "light" ? LIGHT_THEME : DARK_THEME);
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });

    return () => observer.disconnect();
  }, []);

  return colors;
}
