/**
 * ux-1209 F8: after a close, three toasts ("Position closed…", "Approve once more to move … back", "… is back in your
 * wallet") stacked over the order ticket. A success now retires the pending "next step" info notices,
 * and at most 3 toasts show.
 */
import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { ToastProvider, useToast } from "@/hooks/useToast";

const wrapper = ({ children }: { children: ReactNode }) => <ToastProvider>{children}</ToastProvider>;

describe("toast stacking (F8)", () => {
  it("a success retires the info notice it answers", () => {
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => result.current.toast("Position closed.", "success"));
    act(() => result.current.toast("Approve once more to move 99.78 USDC back to your wallet.", "info"));
    act(() => result.current.toast("99.78 USDC is back in your wallet.", "success"));
    expect(result.current.toasts.map((t) => t.type)).toEqual(["success", "success"]);
  });
  it("keeps at most 3", () => {
    const { result } = renderHook(() => useToast(), { wrapper });
    for (let i = 0; i < 5; i++) act(() => result.current.toast(`m${i}`, "warning"));
    expect(result.current.toasts.map((t) => t.message)).toEqual(["m2", "m3", "m4"]);
  });
  it("CONTROL: an info toast alone stays", () => {
    const { result } = renderHook(() => useToast(), { wrapper });
    act(() => result.current.toast("Copied", "info"));
    expect(result.current.toasts).toHaveLength(1);
  });
});
