// @vitest-environment jsdom
/** The price ruler: level with the chart inside its pane, everything else still on the page, no figure of its own. */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PriceRuler, RangeRow, rangeAt, rangeSpan, rulerMap, rulerTicks, tickText } from "@/components/lean/scale";
import { placeFlags, tickStep } from "@/components/lean/scale/ruler-math";

const view = { hi: 0.126, lo: 0.106, top: 40, bottom: 440 }, H = 500;
describe("where a price stands", () => {
  const m = rulerMap(view, H)!;
  it("is where the chart draws it, inside the chart's pane", () => {
    for (const [p, y] of [[0.126, 40], [0.116, 240], [0.106, 440], [0.121, 140]] as const) expect(m.y(p)).toBeCloseTo(y, 6);
    for (const p of [0.107, 0.1162, 0.1259]) expect(m.price(m.y(p))).toBeCloseTo(p, 10);
  });
  it("is still on the ruler, in the pressed end, when the chart does not show it", () => {
    const [near, far, zero] = [m.y(0.1), m.y(0.0885), m.y(0.000001)];
    expect(near).toBeGreaterThan(440);
    expect(far).toBeGreaterThan(near);
    expect(zero).toBeGreaterThan(far);
    expect(zero).toBeLessThan(H);
    expect(m.y(10)).toBeGreaterThan(0);
    expect(m.y(10)).toBeLessThan(40);
    expect([m.far(0.0885), m.far(0.116), m.far(1)]).toEqual([-1, 0, 1]);
    expect(m.price(m.y(0.0885))).toBeCloseTo(0.0885, 8);
  });
  it("follows a chart that counts in ratios, and is nothing where there is no chart", () => {
    const l = rulerMap({ hi: 4, lo: 1, top: 0, bottom: 100, log: true }, 100)!;
    expect(l.y(2)).toBeCloseTo(50, 6);
    expect(l.y(0)).toBe(100);
    for (const bad of [{ ...view, hi: NaN }, { ...view, hi: 0.1 }, { ...view, bottom: 40 }, { ...view, lo: 0, log: true }]) expect(rulerMap(bad, H)).toBeNull();
  });
});

describe("ticks", () => {
  it("step by 1, 2 or 5 of a place, far enough apart, all with the same places", () => {
    for (const [px, least, step] of [[1, 34, 50], [0.00005, 34, 0.002], [0.000001, 30, 0.00005], [3, 34, 200]] as const) expect(tickStep(px, least)).toBeCloseTo(step, 12);
    const t = rulerTicks(view), major = t.filter((x) => x.major);
    expect(major.map((x) => x.text)).toEqual(["0.106", "0.108", "0.110", "0.112", "0.114", "0.116", "0.118", "0.120", "0.122", "0.124", "0.126"]);
    expect(t.length).toBeGreaterThan(major.length * 3);
  });
  it("counts the zeros of a very small price, as every other price of the app", () => {
    expect(tickText(0.00000123, 0.00000001)).toBe("0.0₅123");
    expect(tickText(0.000012, 0.0000005)).toBe("0.0₄120");
    expect(tickText(0.00031, 0.00001)).toBe("0.00031");
    expect(tickText(65_500, 500)).toBe("65,500");
  });
  it("gives none for a pane without a height or a price", () => {
    expect(rulerTicks({ hi: 1, lo: 1, top: 0, bottom: 10 })).toEqual([]);
  });
});

describe("flags", () => {
  it("stand beside the plate, never over it or each other, and stay on the ruler", () => {
    const at = placeFlags({ y: 250, h: 46 }, [{ y: 240, h: 22 }, { y: 236, h: 26 }], 500);
    expect(at.map((f) => f.at)).toEqual([216, 192]);
    expect(placeFlags({ y: 450, h: 46 }, [{ y: 495, h: 26 }], 500)[0]!.at).toBe(487);
  });
});

describe("the ruler", () => {
  const base = {
    view, height: H, width: 176, side: "long" as const, say: "Price 0.1162. Liquidated at 0.08853.",
    now: { price: 0.1162, text: "0.1162", label: "Now" }, entry: { price: 0.1174, text: "0.1174", label: "Get in" }, liq: { price: 0.0885, text: "0.08853", label: "Liquidated" },
  };
  it("shows the page's own texts, and one sentence to a screen reader", () => {
    render(<PriceRuler {...base} have={(p) => `$${(p * 1000).toFixed(2)}`} />);
    expect(screen.getByRole("img", { name: base.say })).toBeTruthy();
    expect(screen.getByTestId("price-ruler-liq").textContent).toBe("Liquidated0.08853");
    expect(screen.getByTestId("price-ruler-entry").textContent).toBe("Get in0.1174");
    expect(screen.getByTestId("price-ruler-now").textContent).toBe("0.1162");
    expect(screen.getByText("$124.00")).toBeTruthy();
    expect(screen.getByText("You'd have")).toBeTruthy();
  });
  it("draws the leverage with the liquidation: towards the price is more, never past the market's end", () => {
    const set = vi.fn();
    render(<PriceRuler {...base} testid="r2" lever={{ value: 2, min: 1, max: 5, set }} />);
    const flag = screen.getByTestId("r2-liq");
    fireEvent.pointerDown(flag, { clientY: 400, pointerId: 1, button: 0 });
    fireEvent.pointerMove(flag, { clientY: 350, pointerId: 1 });
    expect(set).toHaveBeenLastCalledWith(2.8);
    fireEvent.pointerMove(flag, { clientY: -900, pointerId: 1 });
    expect(set).toHaveBeenLastCalledWith(5);
    fireEvent.pointerMove(flag, { clientY: 900, pointerId: 1 });
    expect(set).toHaveBeenLastCalledWith(1);
    fireEvent.pointerUp(flag, { pointerId: 1 });
    set.mockClear();
    fireEvent.pointerMove(flag, { clientY: 0, pointerId: 1 });
    expect(set).not.toHaveBeenCalled();
  });
  it("stands empty at its place while there is no chart", () => {
    render(<PriceRuler {...base} testid="r3" view={null} />);
    expect(screen.getByTestId("r3").children).toHaveLength(0);
    expect(screen.getByTestId("r3").style.width).toBe("176px");
  });
});

describe("a position as a distance", () => {
  it("has now in the middle and nearer nearer", () => {
    expect(rangeSpan([{ now: 1.39, entry: 1.41, liq: 0.47 }, { now: 1, entry: 0.72, liq: null }])).toBe(60);
    expect(rangeSpan([{ now: 1, entry: 0.72, liq: null }])).toBeCloseTo(28, 6);
    expect([rangeAt(1, 1, 50), rangeAt(0.75, 1, 50), rangeAt(0.01, 1, 50), rangeAt(9, 1, 50)]).toEqual([50, 26, 2, 98]);
  });
  it("says it in words, also that there is no liquidation, or that it is not known", () => {
    const words = (now: number | null, liq: number | null | undefined) => {
      const { container, unmount } = render(<RangeRow now={now} entry={0.9} liq={liq} span={60} gain testid="row" />);
      const out = [screen.getByTestId("row").getAttribute("aria-label"), !!container.querySelector("[data-mark=liq]")];
      unmount();
      return out;
    };
    expect(words(1, 0.5)).toEqual(["Entry 10.0% below the price now. Liquidation 50.0% away.", true]);
    expect(words(1, null)).toEqual(["Entry 10.0% below the price now. No liquidation price.", false]);
    expect(words(1, undefined)).toEqual(["Entry 10.0% below the price now. Liquidation not known.", false]);
    expect(words(null, 0.5)).toEqual(["No price now", false]);
  });
});
