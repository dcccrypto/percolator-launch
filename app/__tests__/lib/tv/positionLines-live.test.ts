import { describe, expect, it } from "vitest";
import { DARK_THEME, LIGHT_THEME } from "@/hooks/useChartTheme";
import { desiredLines, LINE_KINDS, LIVE_LABEL, MARK_LABEL_SMOOTHED } from "@/lib/tv/positionLines";

describe("live DEX line next to the smoothed Mark", () => {
  const base = { markPrice: 0.0036, prevMarkPrice: null, liqPrice: null, entryPrice: null, prefs: { liq: true, entry: true }, theme: DARK_THEME };

  it("draws a separately labelled Live line and relabels the Mark as smoothed", () => {
    const d = desiredLines({ ...base, livePrice: 0.00372 });
    expect(d.live).toMatchObject({ price: 0.00372, text: LIVE_LABEL, color: DARK_THEME.liveLine, style: 0 });
    expect(d.mark?.text).toBe(MARK_LABEL_SMOOTHED);
    expect(d.mark?.style).toBe(2); // Mark stays dashed, Live is solid: the two never look alike
  });

  it("no live price: no Live line and the Mark keeps its plain label (negative control)", () => {
    for (const livePrice of [undefined, null, 0, -1, NaN, Infinity]) {
      const d = desiredLines({ ...base, livePrice });
      expect(d.live).toBeUndefined();
      expect(d.mark?.text).toBe("Mark");
    }
  });

  it("the Live line hides with the Mark line (Mark series view)", () => {
    expect(desiredLines({ ...base, livePrice: 0.0037, showMark: false }).live).toBeUndefined();
  });

  it("is reconciled like the others and has a distinct colour in both themes", () => {
    expect(LINE_KINDS).toContain("live");
    for (const t of [DARK_THEME, LIGHT_THEME]) {
      expect(t.liveLine).toBeTruthy();
      expect([t.neutralLine, t.entryLine, t.upColor, t.downColor]).not.toContain(t.liveLine);
    }
  });
});
