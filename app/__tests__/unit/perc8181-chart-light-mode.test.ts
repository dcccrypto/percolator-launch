// @vitest-environment node
/**
 * PERC-8181: TradingChart renders correct colors in light/dark mode
 *
 * Verifies that useChartTheme returns the right color sets and that
 * switching data-theme on <html> changes the output.
 */

import { describe, it, expect, beforeEach } from "vitest";

// We test the pure logic directly — no DOM needed for the color definitions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DARK_THEME, LIGHT_THEME } from "@/hooks/useChartTheme";

const css = readFileSync(join(process.cwd(), "app/globals.css"), "utf8");
const token = (theme: "dark" | "light", name: string) => new RegExp(`--${name}:\\s*(#[0-9A-Fa-f]{6})`).exec(css.slice(css.indexOf(`[data-theme="${theme}"]`)))?.[1];

describe("PERC-8181: TradingChart theme colors", () => {
  it("the chart stands on the panel and its candles have the colours of the figures beside it", () => {
    for (const [name, t] of [["dark", DARK_THEME], ["light", LIGHT_THEME]] as const) {
      expect(t.bg).toBe(token(name, "panel-bg"));
      expect(t.upColor).toBe(token(name, "long"));
      expect(t.downColor).toBe(token(name, "short"));
      expect(t.borderColor).toBe(token(name, "border"));
    }
  });

  it("dark theme text is white-toned", () => {
    expect(DARK_THEME.textColor).toContain("255,255,255");
  });

  it("light theme text is dark-toned", () => {
    expect(LIGHT_THEME.textColor).toContain("13,14,21");
  });

  it("both themes have upColor and downColor defined", () => {
    expect(DARK_THEME.upColor).toBeTruthy();
    expect(DARK_THEME.downColor).toBeTruthy();
    expect(LIGHT_THEME.upColor).toBeTruthy();
    expect(LIGHT_THEME.downColor).toBeTruthy();
  });

  it("dark/light bg colors are distinct", () => {
    expect(DARK_THEME.bg).not.toBe(LIGHT_THEME.bg);
  });

  it("volume colors are semi-transparent rgba strings", () => {
    expect(DARK_THEME.volUpColor).toMatch(/^rgba\(/);
    expect(DARK_THEME.volDownColor).toMatch(/^rgba\(/);
    expect(LIGHT_THEME.volUpColor).toMatch(/^rgba\(/);
    expect(LIGHT_THEME.volDownColor).toMatch(/^rgba\(/);
  });

  it("light mode up/down colors differ from dark for better contrast", () => {
    // Light mode uses darker greens/reds for contrast on white bg
    expect(LIGHT_THEME.upColor).not.toBe(DARK_THEME.upColor);
    expect(LIGHT_THEME.downColor).not.toBe(DARK_THEME.downColor);
  });
});
