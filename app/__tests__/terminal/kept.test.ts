// @vitest-environment happy-dom
/** a choice this browser keeps (terminal/kept.ts) */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { __forgetKeptForTest, useKept } from "@/components/lean/app/terminal/kept";

const ok = (t: string) => /^\d+$/.test(t);
afterEach(() => { cleanup(); __forgetKeptForTest(); window.localStorage.clear(); });

describe("useKept", () => {
  it("keeps a value, for every part of the page that reads it and for the next visit", () => {
    const a = renderHook(() => useKept("t:x", ok)), b = renderHook(() => useKept("t:x", ok));
    expect(a.result.current[0]).toBeNull();
    act(() => a.result.current[1]("240"));
    expect([a.result.current[0], b.result.current[0], window.localStorage.getItem("t:x")]).toEqual(["240", "240", "240"]);
    a.unmount(); expect(renderHook(() => useKept("t:x", ok)).result.current[0]).toBe("240");
    act(() => b.result.current[1](null));
    expect([b.result.current[0], window.localStorage.getItem("t:x")]).toEqual([null, null]);
  });
  it("throws away what does not pass: written by an older page, or set here", () => {
    window.localStorage.setItem("t:y", "tall");
    const h = renderHook(() => useKept("t:y", ok));
    expect(h.result.current[0]).toBeNull();
    act(() => h.result.current[1]("12")); expect(h.result.current[0]).toBe("12");
    act(() => h.result.current[1]("-3")); expect(h.result.current[0]).toBeNull();
  });
});
