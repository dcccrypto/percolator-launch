// @vitest-environment happy-dom
/** There is one kind of toast: what a shared part says through the old one comes out of the kit's, once, and a failure stays. */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { ToastProvider, useToast } from "@/hooks/useToast";
import { OneToast } from "@/components/lean/shell/OneToast";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";

let toast: ReturnType<typeof useToast>["toast"];
const Part = () => { toast = useToast().toast; return null; };
afterEach(() => { cleanup(); __clearToastsForTest(); vi.useRealTimers(); });

it("a wallet's refusal and a copied address are said by the one toast", () => {
  vi.useFakeTimers(); render(<ToastProvider><Part /><OneToast /><Toaster /></ToastProvider>);
  act(() => toast("The wallet did not connect.", "error")); act(() => toast("Copied", "success"));
  const seen = () => screen.getAllByTestId("order-toast").map((x) => [x.dataset.stage, x.textContent]);
  expect(seen()).toEqual([["failed", "The wallet did not connect."], ["done", "Copied"]]); expect(screen.queryByTestId("toast")).toBeNull();
  act(() => { vi.advanceTimersByTime(7_000); }); expect(seen()).toEqual([["failed", "The wallet did not connect."]]);
});
