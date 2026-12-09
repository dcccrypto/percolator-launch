/**
 * ux-1209 F8 + council ux1209-4038 r1 #3: after a close, the sweep's "Approve once more to move … back" prompt is
 * replaced by its own result; nothing else is retired; at most 3 toasts, but an error is never pushed out.
 */
import { describe, it, expect } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { ToastProvider, useToast, useToastContext } from "@/hooks/useToast";

const wrapper = ({ children }: { children: ReactNode }) => <ToastProvider>{children}</ToastProvider>;
const useBoth = () => ({ ...useToast(), ctx: useToastContext() });

describe("toast stacking (F8)", () => {
  it("the sweep result replaces exactly its prompt", () => {
    const { result } = renderHook(useBoth, { wrapper });
    act(() => result.current.ctx.toast("Position closed.", "success"));
    act(() => result.current.ctx.toast("Approve once more to move 99.78 USDC back to your wallet.", "info", { key: "close-sweep" }));
    act(() => result.current.ctx.toast("99.78 USDC is back in your wallet.", "success", { replaces: "close-sweep" }));
    expect(result.current.toasts.map((t) => t.message)).toEqual(["Position closed.", "99.78 USDC is back in your wallet."]);
  });
  it("a success does NOT retire an unrelated info (partial close: the rest is still open)", () => {
    const { result } = renderHook(useBoth, { wrapper });
    act(() => result.current.toast("Closed 0.2 of 0.32 SOL; the rest of your position is still open.", "info"));
    act(() => result.current.toast("Copied", "success"));
    expect(result.current.toasts.map((t) => t.type)).toEqual(["info", "success"]);
  });
  it("council r2 G: the result retires its prompt even when an identical result is already showing", () => {
    const { result } = renderHook(useBoth, { wrapper });
    act(() => result.current.ctx.toast("8.34 USDC is back in your wallet.", "success"));
    act(() => result.current.ctx.toast("Approve once more to move 8.34 USDC back to your wallet.", "info", { key: "close-sweep" }));
    act(() => result.current.ctx.toast("8.34 USDC is back in your wallet.", "success", { replaces: "close-sweep" }));
    expect(result.current.toasts.map((t) => t.message)).toEqual(["8.34 USDC is back in your wallet."]);
  });
  it("council r2 G: over the cap a success goes before a partial-close info", () => {
    const { result } = renderHook(useBoth, { wrapper });
    act(() => result.current.toast("Closed 0.2 of 0.32 SOL. The rest of your position is still open.", "info"));
    act(() => result.current.toast("s1", "success"));
    act(() => result.current.toast("s2", "success"));
    act(() => result.current.toast("s3", "success"));
    expect(result.current.toasts.map((t) => t.message)).toEqual(["Closed 0.2 of 0.32 SOL. The rest of your position is still open.", "s2", "s3"]);
  });
  it("keeps at most 3, dropping the oldest non-error", () => {
    const { result } = renderHook(useBoth, { wrapper });
    for (let i = 0; i < 5; i++) act(() => result.current.toast(`m${i}`, "warning"));
    expect(result.current.toasts.map((t) => t.message)).toEqual(["m2", "m3", "m4"]);
  });
  it("an error is never pushed out by newer toasts", () => {
    const { result } = renderHook(useBoth, { wrapper });
    act(() => result.current.toast("Couldn't reach Solana. Nothing was sent.", "error"));
    for (let i = 0; i < 4; i++) act(() => result.current.toast(`m${i}`, "success"));
    expect(result.current.toasts.some((t) => t.type === "error")).toBe(true);
    expect(result.current.toasts).toHaveLength(3);
  });
});
