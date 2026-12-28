// @vitest-environment happy-dom
/** What the ruler of the trade page says: the position's own figures, the day against the price that is shown, ages. And the range that the chart tells it. */
import { describe, expect, it, vi } from "vitest";
import { seatWorth } from "@/hooks/lean/addons/useLivePrice";
import { atomsOf, dayChange, haveText, heldOrder, liqFlag, plateLine, rulerSay } from "@/components/lean/app/trade/ruler-figures";
import { axisHeld, besideRuler, fingerOn, markApart, priceAt, usePointed, chartAxis, holdAxis, sayPointed, sayRange, stretched, useChartRange } from "@/components/lean/app/trade/chart/range";
import { priceText } from "@/components/lean/kit/figures";
import { shownOrder } from "@/components/lean/addons/seat-ticket/tell";

const U = 1_000_000n;
/** 1,000 tokens a unit: long 2 units, opened at 100, valued at 110 by the last read, liquidated at 60 */
const seat = (o: { side?: "long" | "short"; liq?: bigint | null; liquidatable?: boolean } = {}) => ({ account: { equity: 100n * U, positions: [{ side: o.side ?? "long" as const, size: 2n * U, notional: 220n * U, health: { liqPrice: o.liq === undefined ? 60n * U : o.liq, liquidatable: o.liquidatable ?? false } }] } });
const held = (o = {}) => heldOrder("M", seat(o), 100n * U, 1_000n, 110n * U)!;

describe("a position on the ruler", () => {
  it("has its entry and the program's liquidation per token, and what one would have is the seat's worth at that price", () => {
    const h = held(); expect([h.entry, h.liq]).toEqual([{ price: 0.1, text: "0.1000" }, { price: 0.06, text: "0.06000" }]);
    for (const p of [0.08, 0.1, 0.11, 0.2]) expect(h.haveAt!(p)).toBe(seatWorth(seat().account, { px: atomsOf(p, 1_000n)!, state: "live" }));
    expect(h.haveAt!(0.11)).toBe(100n * U); expect(h.haveAt!(0.1)).toBe(80n * U); // 2 units, 10 lower
    expect(h.lever).toBeNull();
  });
  it("a short gains downwards", () => { const h = held({ side: "short", liq: 150n * U }); expect(h.haveAt!(0.1)).toBe(120n * U); expect(haveText(h, 0.1)).toBe("$120.00"); expect(haveText(h, 0.15)).toBe(""); });
  it("past the liquidation nothing is said, and an unknown figure is a dash of the ruler, not a zero", () => { expect(haveText(held(), 0.06)).toBe(""); expect(haveText(held(), 0.061)).not.toBe(""); expect(haveText({ ...held(), haveAt: null }, 0.1)).toBeNull(); });
  it("none, near nothing, not known: three different things", () => {
    expect(liqFlag(held({ liq: null }), 0.11)).toEqual({ price: 0, text: "never", quiet: true });
    expect(liqFlag(held({ side: "short", liq: null }), 0.11)).toMatchObject({ price: Infinity, quiet: true });
    expect(liqFlag(held({ liq: U / 2n }), 0.11)).toMatchObject({ text: "near 0" }); expect(liqFlag(held({ liq: U / 2n }), 0.11)).not.toHaveProperty("away");
    expect(liqFlag(held({ liq: 55n * U }), 0.11)!.away).toBe("−50%"); expect(liqFlag(held({ side: "short", liq: 165n * U }), 0.11)!.away).toBe("+50%"); // far away the flag stands at the end of the ruler: this says how far (N5)
    expect(liqFlag(held({ liq: null, liquidatable: true }), 0.11)).toBeNull();
    expect(liqFlag(held({ liq: 102_300_000n }), 0.11)!.away).toBe("−7.0%"); expect(liqFlag(held({ liq: 109_600_000n }), 0.11)!.away).toBe("−0.4%"); // near it matters most: with a decimal
    const closing = seat({ liq: null }); (closing.account.positions[0]!.health as { status?: string }).status = "unknown"; expect(liqFlag(heldOrder("M", closing, 100n * U, 1_000n, 110n * U)!, 0.11)).toBeNull(); // a market that is closing: not known is not "never"
  });
  it("is nothing without a position, or where the unit of the market is not known", () => { expect(heldOrder("M", null, 1n, 1n, 1n)).toBeNull(); expect(heldOrder("M", { account: { equity: 1n, positions: [] } }, 1n, 1n, 1n)).toBeNull(); expect(heldOrder("M", seat(), 1n, null, 1n)).toBeNull(); });
  it("the same position reads the same with the order box open and folded away, and never further from its liquidation than it is", () => {
    for (const [side, liq, mark] of [["long", 17_391_234n, 65_967_000n], ["short", 4_760_580n, 3_205_300n], ["long", 100n, 65_967_000n], ["long", null, 65_967_000n]] as const) {
      const size = 2n * U, pos = { side, size, notional: (size * mark) / U, health: { liqPrice: liq, liquidatable: false, status: "healthy" } }, view = { account: { equity: 100n * U, positions: [pos] }, seat: { seq: 1n, portfolio: { toBase58: () => "S" } }, address: { toBase58: () => "S" } }, signed = side === "long" ? size : -size;
      const box = shownOrder({ address: { toBase58: () => "M" }, markPrice: mark } as never, true, { per: 1_000n, held: signed, view, pos, moneyBox: { less: null }, all: null, after: null, q: null, added: 0n, cost: null, gate: {}, sending: false, adds: true, range: null, comes: undefined } as never).order;
      const own = heldOrder("M", { account: view.account }, null, 1_000n, mark)!; expect(own.liq).toEqual(box.liq); expect([own.side, own.stage]).toEqual([box.side, box.stage]);
      if (liq && liq > 1_000n) expect(side === "long" ? Number((own.liq as { text: string }).text) >= Number(liq) / 1e9 : Number((own.liq as { text: string }).text) <= Number(liq) / 1e9).toBe(true);
    }
    expect(heldOrder("M", { account: { equity: 1n, positions: [{ side: "long", size: U, notional: U, health: { liqPrice: 17_391_234n, liquidatable: false } }] } }, null, 1_000n, 65_967_000n)!.liq).toMatchObject({ text: "0.01740" });
  });
  it("is one sentence for a screen reader", () => {
    const now = { price: 0.11, text: priceText(0.11) };
    expect(rulerSay(held(), now, true)).toBe("Price 0.1100. Your entry 0.1000. Liquidated at 0.06000, 45% below. At this price you would have $100.00.");
    expect(rulerSay(held(), { price: 0.05, text: "0.05000" }, true)).not.toContain("you would have"); // past the liquidation there is nothing to have
    expect(rulerSay(held({ liq: null }), now, true)).toContain("Never liquidated."); expect(rulerSay(null, now, false)).toBe("No live price. Last price 0.1100."); expect(rulerSay(null, null, true)).toBe("No price.");
  });
});

describe("the plate", () => {
  const p = { state: "live" as const, stoppedFor: 0, known: true, answered: 1, same: 2, change: 3.123 };
  it("the day is worked out from the price that is shown: after a fall of a third it does not say -2.59%", () => {
    expect(dayChange(-2.59, 0.67, 1)).toBeCloseTo(-34.735, 2); expect(dayChange(5, 1, 1)).toBeCloseTo(5, 9);
    for (const bad of [[null, 1, 1], [undefined, 1, 1], [1, null, 1], [1, 1, 0], [NaN, 1, 1]] as const) expect(dayChange(...bad)).toBeNull();
  });
  it("says the day, or how old the price is, or for how long it stands; a good price is never warned about", () => {
    expect(plateLine(p)).toEqual({ text: "+3.12% 24h", old: false }); expect(plateLine({ ...p, change: -2.66 }).text).toBe("−2.66% 24h"); expect(plateLine({ ...p, change: null }).text).toBe("");
    expect(plateLine({ ...p, answered: 5 }).old).toBe(false); expect(plateLine({ ...p, answered: 6 })).toEqual({ text: "6 s old", old: true });
    expect(plateLine({ ...p, same: 39 }).text).toBe("+3.12% 24h"); expect(plateLine({ ...p, same: 41 })).toEqual({ text: "Same for 41 s", old: false });
    expect(plateLine({ ...p, state: "stopped" })).toEqual({ text: "No live price", old: true }); expect(plateLine({ ...p, state: "stopped", stoppedFor: 240 }).text).toBe("Not live, 4 min"); expect(plateLine({ ...p, known: false }).text).toBe("No price yet");
  });
});

describe("the range of the chart", () => {
  const el = {} as HTMLElement, r = { hi: 2, lo: 1, log: false, el, offset: 0, height: 100 };
  it("is told by one chart at a time: the one that goes takes away only its own", async () => {
    const { renderHook, act } = await import("@testing-library/react"), a = {}, b = {}, axis = { stretch: vi.fn(), reset: vi.fn() }, { result } = renderHook(() => useChartRange());
    act(() => sayRange(a, r, axis)); expect(result.current).toBe(r); const was = result.current; act(() => sayRange(a, { ...r }, axis)); expect(result.current).toBe(was); // the same numbers draw nothing anew
    act(() => sayRange(b, { ...r, hi: 3 }, axis)); act(() => sayRange(a, null)); expect(result.current!.hi).toBe(3); expect(chartAxis()).toBe(axis);
    act(() => sayRange(b, { ...r, hi: 1 })); expect(result.current).toBeNull(); act(() => sayRange(b, null)); expect(chartAxis()).toBeNull(); sayPointed(1); holdAxis(true); expect(axisHeld()).toBe(true); holdAxis(false);
  });
  it("one finger on the chart points from the first touch and as it moves; two fingers, and none, point at nothing", async () => {
    const { renderHook, act } = await import("@testing-library/react"), me = {}, pane = new EventTarget(), { result } = renderHook(() => usePointed()), touch = (n: string, ...ys: number[]) => act(() => { pane.dispatchEvent(Object.assign(new Event(n), { touches: ys.map((y) => ({ clientY: y })) })); });
    act(() => sayRange(me, { ...r, height: 101 })); const off = fingerOn(pane, () => 10);
    touch("touchstart", 60); expect(result.current).toBeCloseTo(1.5, 9); act(() => sayPointed(1.9)); expect(result.current).toBeCloseTo(1.5, 9); // the library's own word waits meanwhile
    touch("touchmove", 85); expect(result.current).toBeCloseTo(1.25, 9); act(() => sayRange(me, { ...r, hi: 3, height: 101 })); expect(result.current).toBeCloseTo(1.5, 9); act(() => sayRange(me, { ...r, height: 101 })); // the chart moved under a finger that rests
    touch("touchmove", 85, 40); expect(result.current).toBeNull(); touch("touchstart", 60); touch("touchend"); expect(result.current).toBeNull();
    act(() => sayPointed(1.9)); expect(result.current).toBe(1.9); act(() => sayPointed(null)); off(); touch("touchstart", 60); expect(result.current).toBeNull(); act(() => sayRange(me, null));
    expect([priceAt({ hi: 4, lo: 1, log: true, height: 101 }, 50), priceAt({ hi: 4, lo: 1, log: false, height: 101 }, 120)]).toEqual([expect.closeTo(2, 9), null]);
  });
  it("stretches about its middle: down is more prices, up is fewer, and back is where it was", () => {
    const more = stretched({ from: 1, to: 2 }, 1.5, 80, 400), less = stretched({ from: 1, to: 2 }, 1.5, -80, 400);
    expect(more.to - more.from).toBeGreaterThan(1); expect(less.to - less.from).toBeLessThan(1); expect(more.from + more.to).toBeCloseTo(3, 9); expect(stretched({ from: 1, to: 2 }, 1.5, 0, 400)).toEqual({ from: 1, to: 2 });
  });
  it("beside the ruler the chart keeps the entry as a dash, and the mark in grey dots while it is not at the price", () => {
    const line = (color: string, text = "") => ({ price: 0.116, color, style: 0 as const, width: 2 as const, text }), all = { mark: line("purple"), entry: line("purple", "Your entry"), liq: line("red"), close: line("amber") }, entry = { ...line("purple"), width: 1, text: "" }; // no words on a line: the ruler names the entry, the key over the chart the mark
    expect(besideRuler(all, { liveLine: "grey" }, true)).toEqual({ mark: { ...line("grey"), width: 1, style: 1, text: "" }, entry });
    expect(besideRuler(all, { liveLine: "grey" }, false)).toEqual({ entry }); expect(besideRuler({}, { liveLine: "grey" }, true)).toEqual({});
  });
  it("the mark is apart from the price at more than 0.1 %, never without a price", () => {
    expect([[1_001n, 1_000n], [1_002n, 1_000n], [998n, 1_000n], [999n, 1_000n], [0n, 1_000n], [1_000n, 0n]].map(([m, n]) => markApart(m!, n!))).toEqual([false, true, true, false, false, false]);
  });
});

describe("a ruler without a chart", () => {
  it("finds a range of its own after a while, stands still while the price moves in it, and goes when the chart comes", async () => {
    const { renderHook, act } = await import("@testing-library/react"), { useOwnView } = await import("@/components/lean/app/trade/ChartRuler"); vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook((p: { key: string; missing: boolean; px: number }) => useOwnView(p.key, p.missing, p.px, 500), { initialProps: { key: "A", missing: true, px: 100 } });
      act(() => void vi.advanceTimersByTime(7_000)); expect(result.current).toBeNull(); act(() => void vi.advanceTimersByTime(1_500)); const v = result.current!; expect([v.hi, v.lo]).toEqual([expect.closeTo(110, 9), 90]);
      rerender({ key: "A", missing: true, px: 105 }); expect(result.current).toBe(v); rerender({ key: "A", missing: true, px: 108 }); expect(result.current!.hi).toBeCloseTo(118.8, 6);
      rerender({ key: "B", missing: true, px: 3 }); expect(result.current).toBeNull(); act(() => void vi.advanceTimersByTime(8_500)); expect(result.current!.hi).toBeCloseTo(3.3, 9); // another market waits anew
      rerender({ key: "B", missing: false, px: 3 }); expect(result.current).toBeNull(); rerender({ key: "B", missing: true, px: 0 }); act(() => void vi.advanceTimersByTime(9_000)); expect(result.current).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
