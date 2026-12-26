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

/* A canvas cannot read CSS variables, so the values of globals.css stand here again: bg is --panel-bg, up and down
   are --long and --short. __tests__/unit/perc8181-chart-light-mode.test.ts holds the two together. */
export const DARK_THEME: ChartTheme = {
  bg: "#0E0F16",
  textColor: "rgba(255,255,255,0.60)",
  gridColor: "rgba(255,255,255,0.05)",
  borderColor: "#1D2030",
  upColor: "#14F195",
  downColor: "#FF4D6A",
  volUpColor: "rgba(20,241,149,0.6)",
  volDownColor: "rgba(255,77,106,0.6)",
  neutralLine: "rgba(255,255,255,0.6)",
  entryLine: "#22d3ee",
  liveLine: "#c084fc",
};

export const LIGHT_THEME: ChartTheme = {
  bg: "#FFFFFF",
  textColor: "rgba(13,14,21,0.65)",
  gridColor: "rgba(13,14,21,0.05)",
  borderColor: "#DCDCE8",
  upColor: "#046A4C",
  downColor: "#B91C1C",
  volUpColor: "rgba(4,106,76,0.5)",
  volDownColor: "rgba(185,28,28,0.5)",
  neutralLine: "rgba(13,14,21,0.55)",
  entryLine: "#0F766E",
  liveLine: "#7430C4",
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
