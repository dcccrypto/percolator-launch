/** The links of the frame: fetched ahead as before, on a visit that opens on the trade page only once the chart stands. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { seen } = vi.hoisted(() => ({ seen: [] as unknown[] }));
vi.mock("next/link", () => ({ default: ({ prefetch, ...p }: { prefetch?: unknown; href: string }) => { seen.push(prefetch); return <a {...p} />; } }));
const open = async (at: string) => {
  window.history.replaceState(null, "", at);
  const { AheadLink } = await import("@/components/lean/shell/Ahead");
  render(<AheadLink href="/markets">Markets</AheadLink>);
  return import("@/lib/chart-first");
};

describe("a link of the frame", () => {
  beforeEach(() => { vi.useFakeTimers(); vi.resetModules(); seen.length = 0; });
  afterEach(() => { vi.useRealTimers(); window.history.replaceState(null, "", "/"); });

  it.each(["/", "/markets", "/stake", "/trader/abc"])("%s: ahead at once", async (at) => {
    await open(at);
    expect(seen.at(-1)).toBeNull(); // null = Next's own way
  });
  it.each(["/trade", "/trade/abc"])("%s: not before the chart stands", async (at) => {
    const first = await open(at);
    await act(async () => { await vi.advanceTimersByTimeAsync(first.LIMIT_MS - 1_000); });
    expect(seen.every((x) => x === false)).toBe(true);
    act(() => first.noChart());
    expect(seen.at(-1)).toBeNull();
  });
  it("the chart stands: not while somebody has a hand on the page (an order goes first)", async () => {
    const first = await open("/trade/abc"), pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    fireEvent.pointerDown(document.body); // the order button
    act(() => first.chartStands());
    await pass(first.HANDS_OFF_MS - 100);
    expect(seen.at(-1)).toBe(false);
    fireEvent.keyDown(document.body);
    await pass(first.HANDS_OFF_MS - 100);
    expect(seen.at(-1)).toBe(false);
    await pass(200);
    expect(seen.at(-1)).toBeNull();
  });
  it("the chart stands and nobody touches anything: at once; a hand that never rests: at the limit", async () => {
    const first = await open("/trade/abc"), pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    act(() => first.chartStands());
    expect(seen.at(-1)).toBeNull();
    vi.resetModules(); seen.length = 0;
    const again = await open("/trade/abc");
    fireEvent.pointerDown(document.body);
    act(() => again.chartStands());
    for (let t = 0; t < again.LIMIT_MS - 1_000; t += 1_000) { fireEvent.pointerDown(document.body); await pass(1_000); }
    expect(seen.every((x) => x === false)).toBe(true);
    await pass(1_000);
    expect(seen.at(-1)).toBeNull();
  });
  it("the trade page without a chart: when the limit is over", async () => {
    const first = await open("/trade/abc");
    await act(async () => { await vi.advanceTimersByTimeAsync(first.LIMIT_MS); });
    expect(seen.at(-1)).toBeNull();
  });
  it("a press asks for that page's code at once, also before the chart stands, and the chart's library makes room", async () => {
    const first = await open("/trade/abc"), load = vi.fn(async () => {}), other = vi.fn(async () => {}), stop = vi.fn();
    first.codeOf("markets", load); first.codeOf("stake", other); first.whenLeaving(stop);
    fireEvent.click(screen.getByText("Markets"));
    expect([load, other, stop].map((f) => f.mock.calls.length)).toEqual([1, 0, 1]);
  });
  it.each([["in another tab", { ctrlKey: true }], ["in another tab, on a Mac", { metaKey: true }], ["in another window", { shiftKey: true }]])("a press that opens it %s leaves this page as it is", async (_n, how) => {
    const first = await open("/trade/abc"), load = vi.fn(async () => {}), stop = vi.fn();
    first.codeOf("markets", load); first.whenLeaving(stop);
    fireEvent.click(screen.getByText("Markets"), how);
    expect(load.mock.calls.length + stop.mock.calls.length).toBe(0);
  });
  it("another market or the trade page itself: the library goes on; a failed piece is no error here", async () => {
    const first = await open("/trade/abc"), stop = vi.fn();
    first.whenLeaving(stop); first.codeOf("stake", async () => { throw new Error("gone"); });
    first.pressed("/trade"); first.pressed("/trade/def?side=long");
    expect(stop).not.toHaveBeenCalled();
    first.pressed("/stake?fund=1");
    await act(async () => {});
    expect(stop).toHaveBeenCalledTimes(1);
  });
  it("while the order sheet is open nothing goes on, also at the limit; when it shuts, at once", async () => {
    const first = await open("/trade/abc"), pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
    const shut = first.orderSheet();
    act(() => first.chartStands());
    await pass(first.LIMIT_MS + 5_000);
    expect(seen.at(-1)).toBe(false);
    act(shut);
    expect(seen.at(-1)).toBeNull();
  });
  it("two that hold: the last one counts, each once; one that was taken off is not called", async () => {
    const first = await open("/trade/abc"), a = first.orderSheet(), b = first.orderSheet(), f = vi.fn(), off = vi.fn();
    first.whenSheetShut(f); first.whenSheetShut(off)();
    a(); a();
    expect(f).not.toHaveBeenCalled();
    b();
    expect([f.mock.calls.length, off.mock.calls.length]).toEqual([1, 0]);
    first.whenSheetShut(f);
    expect(f).toHaveBeenCalledTimes(2); // none is open: at once
  });
});
