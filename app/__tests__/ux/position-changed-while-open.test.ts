/** ux-1209 F10: the mobile sheet offers "View position" once the position changes while it is open. */
import { describe, it, expect } from "vitest";
import { renderHook } from "@testing-library/react";
import { usePositionChangedWhileOpen } from "@/hooks/usePositionChangedWhileOpen";

describe("usePositionChangedWhileOpen (F10)", () => {
  it("a fill while the sheet is open turns it on; closing the sheet resets it", () => {
    const { result, rerender } = renderHook(({ size, open }) => usePositionChangedWhileOpen(size, open), { initialProps: { size: 0n as bigint | null, open: true } });
    expect(result.current).toBe(false);
    rerender({ size: 321_943n, open: true });
    expect(result.current).toBe(true);
    rerender({ size: 321_943n, open: false });
    expect(result.current).toBe(false);
  });
  it("a position that was already there when the sheet opened does not prompt", () => {
    const { result, rerender } = renderHook(({ size, open }) => usePositionChangedWhileOpen(size, open), { initialProps: { size: 5n as bigint | null, open: false } });
    rerender({ size: 5n, open: true });
    rerender({ size: 5n, open: true });
    expect(result.current).toBe(false);
  });
  it("council r1 #10: a full close (-> 0) or a new empty account (null -> 0) offers nothing to view", () => {
    const { result, rerender } = renderHook(({ size, open }) => usePositionChangedWhileOpen(size, open), { initialProps: { size: 5n as bigint | null, open: true } });
    rerender({ size: 0n, open: true });
    expect(result.current).toBe(false);
    const h2 = renderHook(({ size, open }) => usePositionChangedWhileOpen(size, open), { initialProps: { size: null as bigint | null, open: true } });
    h2.rerender({ size: 0n, open: true });
    expect(h2.result.current).toBe(false);
  });
  it("council r2 C: an account that finishes loading after the sheet opened (null -> existing 5n) is not a fill", () => {
    const { result, rerender } = renderHook(({ size, open, ready }) => usePositionChangedWhileOpen(size, open, ready), { initialProps: { size: null as bigint | null, open: true, ready: false } });
    rerender({ size: 5n, open: true, ready: true });
    expect(result.current).toBe(false);
    rerender({ size: 8n, open: true, ready: true });
    expect(result.current).toBe(true); // a real change after it loaded
  });
  it("no account yet (null) then an account with a position counts as a change", () => {
    const { result, rerender } = renderHook(({ size, open }) => usePositionChangedWhileOpen(size, open), { initialProps: { size: null as bigint | null, open: true } });
    rerender({ size: 10n, open: true });
    expect(result.current).toBe(true);
  });
});
