// @vitest-environment jsdom
/** The price ruler: level with the chart inside its pane, everything else still on the page, no figure of its own. */
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PriceRuler, RangeRow, rangeAt, rangeSpan, rulerMap, rulerTicks, tickText } from "@/components/lean/scale";
import { leverTo, leverWay, placeFlags, tickStep } from "@/components/lean/scale/ruler-math";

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
    expect(placeFlags({ y: 250, h: 46 }, [{ y: 4, h: 26 }], 500, 20)[0]!.at).toBe(33);
    // a low ruler, the price near its top: no room between heading and plate, so the entry stands right under the plate, the liquidation at the foot
    expect(placeFlags({ y: 50, h: 46 }, [{ y: 30, h: 22 }, { y: 160, h: 26 }], 169, 20).map((f) => f.at)).toEqual([84, 156]);
    // and where neither side has room nothing is moved about
    expect(placeFlags({ y: 40, h: 46 }, [{ y: 30, h: 22 }, { y: 75, h: 26 }], 90, 0).map((f) => f.y)).toEqual([30, 75]);
  });
});

describe("the leverage under the finger", () => {
  const long = (x: number) => (x <= 1 ? null : 100 * (1 - (1 / x - 0.05))), short = (x: number) => (x <= 1 ? null : 100 * (1 + (1 / x - 0.05))), o = { liqAt: long, side: "long" as const, min: 1, max: 5 };
  it("is the tenth whose liquidation is nearest, for every tenth, on both sides, in few questions to the box", () => {
    for (let n = 11; n <= 50; n++) for (const d of [-0.2, 0, 0.2]) { expect(leverTo({ ...o, to: long(n / 10)! + d * (long(n / 10 + 0.1)! - long(n / 10)!) })).toBe(n / 10); expect(leverTo({ ...o, side: "short", liqAt: short, to: short(n / 10)! + d * (short(n / 10 + 0.1)! - short(n / 10)!) })).toBe(n / 10); }
    const asked = vi.fn(long); leverTo({ ...o, max: 20, liqAt: asked, to: 70 }); expect(asked.mock.calls.length).toBeLessThan(13);
  });
  it("starts from an order that has no liquidation, stops at the ends, never above what is allowed", () => {
    expect(leverTo({ ...o, to: 0 })).toBe(1); expect(leverTo({ ...o, side: "short", liqAt: short, to: 1e9 })).toBe(1.1); expect(leverTo({ ...o, to: 140 })).toBe(5); expect(leverTo({ ...o, max: 2.27, to: 140 })).toBe(2.2); expect(leverTo({ ...o, max: 1, to: 140 })).toBeNull();
    expect(leverTo({ ...o, liqAt: () => null, to: 50 })).toBeNull(); expect(leverTo({ ...o, to: NaN })).toBeNull();
  });
});

describe("the ruler", () => {
  const base = {
    view, height: H, width: 104, side: "long" as const, say: "Price 0.1162. Liquidated at 0.08853.",
    now: { price: 0.1162, text: "0.1162", label: "Now" }, entry: { price: 0.1174, text: "0.1174", label: "Get in" }, liq: { price: 0.0885, text: "0.08853", label: "Liquidated" },
  };
  it("shows the page's own texts, and one sentence to a screen reader", () => {
    const { rerender } = render(<PriceRuler {...base} have={(p) => `$${(p * 1000).toFixed(2)}`} />);
    expect(screen.getByRole("img", { name: base.say })).toBeTruthy();
    expect(screen.getByTestId("price-ruler-liq").textContent).toBe("Liquidated0.08853");
    expect(screen.getByTestId("price-ruler-entry").textContent).toBe("Get in0.1174");
    expect(screen.getByTestId("price-ruler-now").textContent).toBe("0.1162");
    // at rest it is an axis: what one would have stands nowhere until somebody points
    expect(screen.getByRole("img").textContent).not.toContain("$"); rerender(<PriceRuler {...base} have={null} />); expect(screen.getByRole("img").textContent).not.toContain("have");
  });
  /** a box that answers as the real one: the distance is 1/leverage less a twentieth */
  const Box = ({ said, start = 2, side = "long" as "long" | "short", lo = 0.106 }: { said: (x: number) => void; start?: number; side?: "long" | "short"; lo?: number }) => {
    const [x, setX] = useState(start), s = side === "long" ? 1 : -1, liqAt = (v: number) => 0.116 * (1 - s * (1 / v - 0.05)), liq = liqAt(x);
    return <PriceRuler {...base} view={{ ...view, lo }} side={side} testid="r2" entry={{ price: 0.116, text: "0.1160", label: "Get in" }} liq={{ price: liq, text: liq.toFixed(5), label: "Liquidated" }} lever={{ value: x, min: 1, max: 5, set: (v) => { said(v); setX(v); }, liqAt }} />;
  };
  const placeOf = (el: HTMLElement) => Number(/translateY\(([-\d.]+)px\)/.exec(el.style.transform)![1]) + 15;
  it("the flag of the liquidation goes with the finger: towards the price is more leverage, a step of the slider a px, never past the ends", () => {
    const said = vi.fn(); render(<Box said={said} lo={0.06} />); // the chart shows it: here a step of the slider is about 12 px
    const flag = screen.getByTestId("r2-liq"), from = placeOf(flag);
    fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 });
    for (let y = from; y >= from - 60; y--) fireEvent.pointerMove(flag, { clientY: y, pointerId: 1 });
    expect(Math.abs(placeOf(screen.getByTestId("r2-liq")) - (from - 60))).toBeLessThan(7);
    const steps = said.mock.calls.map(([x]) => x as number); expect(steps.every((x, i) => i === 0 || (x > steps[i - 1]! && x - steps[i - 1]! < 0.101))).toBe(true);
    fireEvent.pointerMove(flag, { clientY: -900, pointerId: 1 }); expect(said).toHaveBeenLastCalledWith(5);
    fireEvent.pointerMove(flag, { clientY: 1900, pointerId: 1 }); expect(said).toHaveBeenLastCalledWith(1);
    fireEvent.pointerUp(flag, { pointerId: 1 }); said.mockClear();
    fireEvent.pointerMove(flag, { clientY: 0, pointerId: 1 }); expect(said).not.toHaveBeenCalled();
  });
  it("a liquidation far outside of the chart: up and back again is the leverage one began with, on both sides, and every height has one leverage", () => {
    for (const side of ["long", "short"] as const) for (const start of [1, 2, 4.2]) {
      const said = vi.fn(), at = (v: number) => (v <= 1 && side === "long" ? null : 0.116 * (1 - (side === "long" ? 1 : -1) * (1 / v - 0.05)));
      const Far = () => { const [x, setX] = useState(start), liq = at(x); return <PriceRuler {...base} view={{ ...view, hi: 0.118, lo: 0.114 }} side={side} testid="r11" entry={{ price: 0.116, text: "0.1160", label: "Get in" }} liq={{ price: liq ?? 0, text: "x", label: "Liquidated" }} lever={{ value: x, min: 1, max: 5, set: (v) => { said(v); setX(v); }, liqAt: at }} />; };
      const { unmount } = render(<Far />), flag = screen.getByTestId("r11-liq"), from = placeOf(flag), s = side === "long" ? -1 : 1, seen: number[] = []; let now = start;
      fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 }); const go = (d: number) => { fireEvent.pointerMove(flag, { clientY: from + s * d, pointerId: 1 }); now = (said.mock.calls.at(-1)?.[0] as number | undefined) ?? start; return now; };
      for (let d = 0; d <= 120; d += 3) seen.push(go(d)); expect(seen[0]).toBe(start); expect(seen.every((x, i) => i === 0 || x >= seen[i - 1]!)).toBe(true); expect(now).toBe(5);
      const back: number[] = []; for (let d = 120; d >= 0; d -= 3) back.unshift(go(d)); expect(back.map((x, i) => Math.abs(x - seen[i]!)).every((x) => x < 0.11)).toBe(true); expect(Math.abs(now - start)).toBeLessThan(0.051);
      for (let d = 0; d >= -120; d -= 3) go(d); expect(now).toBe(1); unmount();
    }
  });
  it("goes the way of the finger from the first px, wherever the chart stands: also when it shows only prices past the liquidation, or its flag had to make room for the price", () => {
    for (const side of ["long", "short"] as const) for (const [lo, hi] of [[0.03, 0.05], [0.106, 0.126], [0.2, 0.24], [0.05, 0.4], [0.115, 0.117]] as const) for (const start of [2, 4.6]) {
      const said = vi.fn(), at = (v: number) => 0.116 * (1 - (side === "long" ? 1 : -1) * (1 / v - 0.05)), towards = side === "long" ? -1 : 1, name = `${side} ${lo} to ${hi} from ${start}`;
      const Any = () => { const [x, setX] = useState(start); return <PriceRuler {...base} view={{ ...view, lo, hi }} side={side} testid="r12" entry={{ price: 0.116, text: "0.1160", label: "Get in" }} liq={{ price: at(x), text: "x", label: "Liquidated" }} lever={{ value: x, min: 1, max: 5, set: (v) => { said(v); setX(v); }, liqAt: at }} />; };
      const { unmount } = render(<Any />), flag = screen.getByTestId("r12-liq"), from = placeOf(flag); fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 }); fireEvent.pointerMove(flag, { clientY: from, pointerId: 1 }); expect(said, name).not.toHaveBeenCalled();
      for (let d = 1; d <= 150; d += 3) fireEvent.pointerMove(flag, { clientY: from + towards * d, pointerId: 1 });
      const steps = said.mock.calls.map(([x]) => x as number); expect(steps.every((x, i) => x > (i ? steps[i - 1]! : start) - 0.001), `${name}: ${steps.join(" ")}`).toBe(true); unmount();
    }
  });
  it("one quick move never runs on by itself: as far as its px go, never against the finger, at limits of 10x and 20x, both ways", () => {
    const runs: string[] = [];
    for (const max of [10, 20]) for (const side of ["long", "short"] as const) for (const start of [1, 1.5, 3]) for (const px of [1, 2, 5, 10, 20]) for (const dir of [1, -1]) {
      const v = { ...view, lo: 0.1155, hi: 0.1178, top: 0.5, bottom: H - 28 }, sg = side === "long" ? 1 : -1, liqAt = (x: number) => 0.1162 * (1 - sg * (1 / x - 0.01)); let now = start;
      const One = () => { const [x, setX] = useState(start); return <PriceRuler {...base} view={v} side={side} testid="r15" liq={{ price: liqAt(x), text: "x", label: "Liq." }} lever={{ value: x, min: 1, max, set: (n) => { now = n; setX(n); }, liqAt }} />; };
      const { unmount } = render(<One />), flag = screen.getByTestId("r15-liq"), from = placeOf(flag), way = leverWay({ view: v, height: H, map: rulerMap(v, H)!, liqAt, side, min: 1, max })!, most = Math.max(0.1, way.step) * px + 0.051;
      fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 }); fireEvent.pointerMove(flag, { clientY: from + dir * px, pointerId: 1 });
      if (Math.abs(now - start) > most) runs.push(`${side} ${start}x of ${max}x, ${dir * px} px: ${now}x, at most ${most.toFixed(2)} away`);
      if ((now - start) * dir * sg > 0.001) runs.push(`${side} ${start}x of ${max}x, ${dir * px} px: against the finger, ${now}x`);
      const last = now; fireEvent.pointerUp(flag, { pointerId: 1 }); if (now !== last) runs.push("moved after the finger was gone"); unmount();
    }
    expect(runs).toEqual([]);
  });
  it("the height of the finger alone says the leverage: any way there, several moves in one drawing, prices and charts that move meanwhile, all give what one straight move gives; up and back is where it began", () => {
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, bad: string[] = [];
    for (const max of [2, 10, 50]) for (const side of ["long", "short"] as const) for (const [lo, hi] of [[0.1155, 0.1178], [0.05, 0.06], [0.2, 0.24]] as const) for (const start of [1.24, 2]) {
      const sg = side === "long" ? 1 : -1, liqAt = (x: number) => (x <= 1 && side === "long" ? null : 0.1162 * (1 - sg * (1 / x - 0.005))); let now = start, move = (_: number) => {};
      const One = () => { const [x, setX] = useState(start), [at, setAt] = useState(0); move = setAt; return <PriceRuler {...base} view={{ ...view, lo: lo * (1 + at), hi: hi * (1 + at), top: 0.5, bottom: H - 28 }} side={side} testid="r16" now={{ price: 0.1162 * (1 + at / 2), text: "x", label: "Now" }} liq={{ price: liqAt(x) ?? 0, text: "x", label: "Liq." }} lever={{ value: x, min: 1, max, set: (n) => { now = n; setX(n); }, liqAt }} />; };
      const go = (ds: number[], together: boolean) => { now = start; const { unmount } = render(<One />), flag = screen.getByTestId("r16-liq"); fireEvent.pointerDown(flag, { clientY: 250, pointerId: 1, button: 0 });
        const one = (d: number) => { fireEvent.pointerMove(flag, { clientY: 250 + d, pointerId: 1 }); }; if (together) act(() => ds.forEach(one)); else ds.forEach((d) => { one(d); const had = now; act(() => move(rnd() * 0.02)); if (now !== had) bad.push("moved under a finger that rests"); });
        fireEvent.pointerUp(flag, { pointerId: 1 }); unmount(); return now; };
      const to = Math.round((rnd() - 0.5) * 120), way = Array.from({ length: 5 }, () => Math.round((rnd() - 0.5) * 160)), want = go([to], true), name = `${side} ${start}x of ${max}x, ${lo} to ${hi}, ${to} px`;
      if (go([...way, to], true) !== want) bad.push(`${name}: another way at once, ${now}x for ${want}x`); if (go([...way, to], false) !== want) bad.push(`${name}: another way slowly, ${now}x for ${want}x`);
      if (go([-30, 30, 0], true) !== start || go([20, -20, 0], false) !== start) bad.push(`${name}: back at ${now}x`); if ((want - start) * to * sg > 0.06) bad.push(`${name}: against the finger, ${want}x`); if (want > max || want < 1) bad.push(`${name}: past the ends, ${want}x`);
    }
    expect(bad).toEqual([]);
  });
  it("a price of nine signs stands closer on the narrow ruler, not on the wide one; one of eight never", () => {
    const at = (width: number, text: string) => { const { unmount } = render(<PriceRuler {...base} width={width} testid="r14" now={{ price: 0.1162, text, label: "Now" }} liq={{ price: 0.0885, text, label: "Liq." }} />), got = ["now", "liq"].map((n) => /tracking-/.test(screen.getByTestId(`r14-${n}`).innerHTML)); unmount(); return got; };
    expect(at(68, "0.0002282")).toEqual([true, true]); expect(at(68, "0.002282")).toEqual([false, false]); expect(at(104, "0.0002282")).toEqual([false, false]);
  });
  it("another side under the finger (key S): it lets go", () => {
    const said = vi.fn(), Sides = ({ side }: { side: "long" | "short" }) => { const [x, setX] = useState(2.5), at = (v: number) => 0.116 * (1 - (side === "long" ? 1 : -1) * (1 / v - 0.05)); return <PriceRuler {...base} side={side} testid="r13" liq={{ price: at(x), text: "x", label: "Liquidated" }} lever={{ value: x, min: 1, max: 5, set: (v) => { said(v); setX(v); }, liqAt: at }} />; };
    const { rerender } = render(<Sides side="long" />), flag = screen.getByTestId("r13-liq"), from = placeOf(flag); fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 }); rerender(<Sides side="short" />); said.mockClear();
    for (let i = 0; i < 5; i++) fireEvent.pointerMove(screen.getByTestId("r13-liq"), { clientY: from + (i % 2), pointerId: 1 }); expect(said).not.toHaveBeenCalled();
  });
  it("one px is one step at most, also where a px is worth more; a finger that rests moves nothing", () => {
    const said = vi.fn(); render(<Box said={said} start={4} />);
    const flag = screen.getByTestId("r2-liq"), from = placeOf(flag);
    fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 }); fireEvent.pointerMove(flag, { clientY: from + 1, pointerId: 1 });
    expect(said.mock.calls.length).toBeLessThanOrEqual(1); if (said.mock.calls.length) expect(said).toHaveBeenLastCalledWith(3.9);
    fireEvent.pointerMove(flag, { clientY: from + 1, pointerId: 1 }); expect(said.mock.calls.length).toBeLessThanOrEqual(2);
  });
  it("never goes past what the box takes at this moment, also when that falls while the finger is down", () => {
    const said = vi.fn(), Falls = ({ max }: { max: number }) => { const [x, setX] = useState(2), liqAt = (v: number) => 0.116 * (1 - (1 / v - 0.05)), liq = liqAt(x); return <PriceRuler {...base} view={{ ...view, lo: 0.06 }} testid="r9" entry={{ price: 0.116, text: "0.1160", label: "Get in" }} liq={{ price: liq, text: liq.toFixed(5), label: "Liquidated" }} lever={{ value: x, min: 1, max, set: (v) => { said(v); setX(v); }, liqAt }} />; };
    const { rerender } = render(<Falls max={5} />), flag = screen.getByTestId("r9-liq"), from = placeOf(flag);
    fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 });
    for (let y = from; y >= from - 60; y--) fireEvent.pointerMove(flag, { clientY: y, pointerId: 1 });
    const reached = said.mock.calls.at(-1)![0] as number; expect(reached).toBeGreaterThan(2.3);
    rerender(<Falls max={2.2} />); said.mockClear();
    // the finger goes one px on, still towards more: the answer is the new end at once, and nothing above it any more
    for (let y = from - 61; y >= from - 90; y--) fireEvent.pointerMove(flag, { clientY: y, pointerId: 1 });
    expect(said.mock.calls.map(([x]) => x)).toEqual([2.2]);
  });
  it("a flag that the box took back is let go: a pointer that only passes over it later sets nothing, and pointing works again", () => {
    const said = vi.fn(), Locks = ({ locked }: { locked: boolean }) => { const [x, setX] = useState(3), liqAt = (v: number) => 0.116 * (1 - (1 / v - 0.05)), liq = liqAt(x); return <PriceRuler {...base} view={{ ...view, lo: 0.06 }} testid="r8" write={(p) => p.toFixed(5)} liq={{ price: liq, text: liq.toFixed(5), label: "Liq." }} lever={locked ? null : { value: x, min: 1, max: 5, set: (v) => { said(v); setX(v); }, liqAt }} />; };
    const { rerender } = render(<Locks locked={false} />), flag = () => screen.getByTestId("r8-liq"), from = placeOf(flag());
    fireEvent.pointerDown(flag(), { clientY: from, pointerId: 1, pointerType: "touch", button: 0 }); expect(screen.getByTestId("r8-pull").textContent).toMatch(/^Liq\. 0\.0\d+3×$/); // beside the finger that covers it
    fireEvent.pointerMove(flag(), { clientY: from - 40, pointerId: 2 }); expect(said).not.toHaveBeenCalled(); // another finger is not the one that took hold
    rerender(<Locks locked />); fireEvent.pointerUp(flag(), { pointerId: 1 }); rerender(<Locks locked={false} />); said.mockClear(); expect(screen.queryByTestId("r8-pull")).toBeNull();
    for (let y = from; y > from - 40; y -= 4) fireEvent.pointerMove(flag(), { clientY: y, pointerId: 1, pointerType: "mouse" }); expect(said).not.toHaveBeenCalled();
    fireEvent.pointerMove(screen.getByTestId("r8"), { clientY: 140, pointerType: "mouse" }); expect(screen.getByTestId("r8-probe")).toBeTruthy();
  });
  it("the chart loses its range under the held flag: the hold ends with the flag, for a mouse that comes back and for a price that moves", () => {
    const said = vi.fn(), Page = ({ there, now = 0.116 }: { there: boolean; now?: number }) => { const [x, setX] = useState(2), liqAt = (v: number) => now * (1 - (1 / v - 0.05)), liq = liqAt(x); return <PriceRuler {...base} view={there ? { ...view, lo: 0.06 } : null} testid="r10" liq={{ price: liq, text: liq.toFixed(5), label: "Liq." }} lever={{ value: x, min: 1, max: 5, set: (v) => { said(v); setX(v); }, liqAt }} />; };
    const { rerender } = render(<Page there />), flag = () => screen.getByTestId("r10-liq"), from = placeOf(flag()), move = (y: number, o = {}) => fireEvent.pointerMove(flag(), { clientY: y, pointerId: 1, pointerType: "mouse", buttons: 1, ...o });
    fireEvent.pointerDown(flag(), { clientY: from, pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 }); for (let y = from; y > from - 12; y--) move(y); expect(said).toHaveBeenCalled();
    rerender(<Page there={false} />); fireEvent.pointerUp(document.body, { pointerId: 1 }); rerender(<Page there />); said.mockClear();
    for (let y = from; y > from - 60; y -= 2) move(y); rerender(<Page there now={0.118} />); expect(said).not.toHaveBeenCalled(); // `buttons` says held: the end of the hold alone has to do
    fireEvent.pointerDown(flag(), { clientY: placeOf(flag()), pointerId: 1, pointerType: "mouse", button: 0, buttons: 1 }); for (let y = 0; y < 60; y++) move(placeOf(flag()) - 3, { buttons: 0 }); expect(said).not.toHaveBeenCalled(); // and a mouse without its button draws nothing
  });
  it("a short is drawn the other way", () => {
    const said = vi.fn(); render(<Box said={said} side="short" />); const flag = screen.getByTestId("r2-liq"), from = placeOf(flag);
    fireEvent.pointerDown(flag, { clientY: from, pointerId: 1, button: 0 }); fireEvent.pointerMove(flag, { clientY: 239, pointerId: 1 });
    expect(said.mock.calls.at(-1)![0]).toBeGreaterThan(2);
  });
  it("the price is there before the chart: its plate alone, no tick and no flag", () => {
    render(<PriceRuler {...base} testid="r4" view={null} early />);
    expect(screen.getByTestId("r4-now").textContent).toBe("0.1162"); expect(screen.queryByTestId("r4-liq")).toBeNull(); expect(screen.getByTestId("r4").querySelector("[data-tick]")).toBeNull();
  });
  it("no liquidation is said without the red and without the hatching", () => {
    render(<PriceRuler {...base} testid="r5" liq={{ price: 0, text: "never", label: "Liquidated", quiet: true }} />);
    expect(screen.getByTestId("r5-liq").textContent).toBe("Liquidatednever"); expect(screen.getByTestId("r5-liq").className).not.toContain("bg-rule-short"); expect(screen.queryByTestId("r5-dead")).toBeNull();
  });
  it("the pointer's price is read off the ruler, and gives way to the plate and the flags", () => {
    const { rerender } = render(<PriceRuler {...base} testid="r6" write={(p) => p.toFixed(5)} have={(p) => `$${(p * 1000).toFixed(2)}`} pointed={0.1221} />);
    expect(screen.getByTestId("r6-probe").textContent).toBe("0.12210"); expect(screen.getByTestId("r6-probe-have").textContent).toBe("You'd have $122.10");
    rerender(<PriceRuler {...base} testid="r6" write={(p) => p.toFixed(5)} have={(p) => `$${(p * 1000).toFixed(2)}`} pointed={0.1163} />); expect(screen.queryByTestId("r6-probe")).toBeNull(); expect(screen.getByTestId("r6-probe-have").textContent).toBe("0.11630You'd have $116.30"); // over the tag of the price now: the tag stays, the figure is said beside it
    expect(screen.getByTestId("r6-probe-have").className).toContain("pointer-events-none"); // under the mouse it would take the pointer from the chart, and be gone
    rerender(<PriceRuler {...base} testid="r6" write={(p) => p.toFixed(5)} pointed={0.1163} />); expect(screen.queryByTestId("r6-probe")).toBeNull();
    fireEvent.pointerMove(screen.getByTestId("r6"), { clientY: 140, pointerType: "mouse" }); expect(screen.getByTestId("r6-probe").textContent).toBe("0.12100");
    fireEvent.pointerLeave(screen.getByTestId("r6")); expect(screen.queryByTestId("r6-probe")).toBeNull();
  });
  it("a finger on the axis reads it at once and as it moves, price and money beside the ruler where the finger does not cover them; it stretches nothing", () => {
    const pull = vi.fn(); render(<PriceRuler {...base} testid="r7" onStretch={pull} write={(p) => p.toFixed(5)} have={(p) => (p > 0.1 ? `$${(p * 1000).toFixed(2)}` : "")} />); const r = screen.getByTestId("r7"), said = () => screen.queryByTestId("r7-probe-have")?.textContent ?? null;
    expect(said()).toBeNull(); fireEvent.pointerDown(r, { clientY: 140, pointerId: 3, pointerType: "touch" }); expect(said()).toBe("0.12100You'd have $121.00");
    const before = said(); fireEvent.pointerMove(r, { clientY: 160, pointerId: 3, pointerType: "touch" }); expect(said()).not.toBe(before); expect(said()).toMatch(/^0\.1\d{4}You'd have \$1\d\d\.\d\d$/);
    fireEvent.pointerDown(r, { clientY: 60, pointerId: 9, pointerType: "touch" }); expect(said()).toMatch(/^0\.1/); const one = said(); fireEvent.pointerMove(r, { clientY: 90, pointerId: 9, pointerType: "touch" }); expect(said()).toBe(one); // the first finger counts
    fireEvent.pointerMove(r, { clientY: -40, pointerId: 3, pointerType: "touch" }); expect(said()).toBeNull(); fireEvent.pointerMove(r, { clientY: H + 40, pointerId: 3, pointerType: "touch" }); expect(said()).toBeNull(); // past the ends there is no scale, and no money
    fireEvent.pointerMove(r, { clientY: 140, pointerId: 3, pointerType: "touch" }); expect(said()).toBe("0.12100You'd have $121.00"); fireEvent.pointerUp(r, { pointerId: 3, pointerType: "touch" }); expect(said()).toBeNull(); expect(pull).not.toHaveBeenCalled();
    fireEvent.pointerDown(r, { clientY: 140, pointerId: 4, pointerType: "mouse", button: 0 }); expect(pull).toHaveBeenCalledWith(0, true);
  });
  it("in the pressed ends stand shares of the price now, and none past the liquidation", () => {
    const { rerender } = render(<PriceRuler {...base} testid="r7" view={{ ...view, bottom: 400 }} liq={null} entry={null} />), far = () => screen.queryAllByTestId("r7-far").map((e) => e.textContent);
    expect(far()).toContain("−25%"); expect(far().every((t) => /^[+−]\d+%$/.test(t!))).toBe(true);
    rerender(<PriceRuler {...base} testid="r7" view={{ ...view, bottom: 400 }} liq={{ price: 0.1, text: "0.1", label: "Liquidated" }} entry={null} />); expect(far()).not.toContain("−25%");
  });
  it("glides when a price moved, and goes at once when the chart was moved", () => {
    const { rerender } = render(<PriceRuler {...base} testid="r8" />), moves = () => screen.getByTestId("r8-now").className.includes("transition-transform");
    rerender(<PriceRuler {...base} testid="r8" now={{ ...base.now, price: 0.117 }} />); expect(moves()).toBe(true);
    rerender(<PriceRuler {...base} testid="r8" view={{ ...view, hi: 0.13 }} />); expect(moves()).toBe(false);
  });
  it("a tick on the very edge of the pane keeps its line and loses its price: the edge would go through it", () => {
    render(<PriceRuler {...base} testid="r10" view={{ hi: 0.126, lo: 0.106, top: 40, bottom: 440 }} />);
    const r = screen.getByTestId("r10"); expect(r.querySelector('[data-tick="0.126"]')).toBeTruthy(); expect(r.textContent).not.toContain("0.126"); expect(r.textContent).toContain("0.124");
  });
  it("stands empty at its place while there is no chart", () => {
    render(<PriceRuler {...base} testid="r3" view={null} />);
    expect(screen.getByTestId("r3").children).toHaveLength(0);
    expect(screen.getByTestId("r3").style.width).toBe("104px");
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
