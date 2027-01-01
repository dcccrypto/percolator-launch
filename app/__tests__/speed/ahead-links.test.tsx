/** The links of the frame: fetched ahead as before, on a visit that opens on the trade page only once the chart stands. */
import { act, render } from "@testing-library/react";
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
    act(() => first.chartStands());
    expect(seen.at(-1)).toBeNull();
  });
  it("the trade page without a chart: when the limit is over", async () => {
    const first = await open("/trade/abc");
    await act(async () => { await vi.advanceTimersByTimeAsync(first.LIMIT_MS); });
    expect(seen.at(-1)).toBeNull();
  });
});
