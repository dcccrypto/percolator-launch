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
  /** The entry line: purple, as everything that is the user's. */
  entryLine: string;
  /** The live (unsmoothed) DEX price line drawn next to the smoothed Mark. */
  liveLine: string;
}

/* A canvas cannot read CSS variables, so the values of globals.css stand here again: bg is --panel-bg, up and down
   are --long and --short. __tests__/unit/perc8181-chart-light-mode.test.ts holds the two together. */
export const DARK_THEME: ChartTheme = {
  bg: "#131216",
  textColor: "rgba(255,255,255,0.60)",
  gridColor: "rgba(255,255,255,0.05)",
  borderColor: "#2A2830",
  upColor: "#3ED598",
  downColor: "#FF6B72",
  volUpColor: "rgba(62,213,152,0.45)",
  volDownColor: "rgba(255,107,114,0.45)",
  neutralLine: "rgba(255,255,255,0.6)",
  entryLine: "#A679FF",
  liveLine: "#A5A0B0",
};

export const LIGHT_THEME: ChartTheme = {
  bg: "#FAF9FC",
  textColor: "rgba(13,14,21,0.65)",
  gridColor: "rgba(13,14,21,0.05)",
  borderColor: "#DDD9E5",
  upColor: "#066F47",
  downColor: "#C01F2E",
  volUpColor: "rgba(6,111,71,0.4)",
  volDownColor: "rgba(192,31,46,0.4)",
  neutralLine: "rgba(13,14,21,0.55)",
  entryLine: "#6A2FD6",
  liveLine: "#5D566E",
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
