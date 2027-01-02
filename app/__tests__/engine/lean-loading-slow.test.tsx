// @vitest-environment happy-dom
/** On a busy RPC the first read retries for half a minute before there is an error: the page says so after 8 s (qa-devnet2-1224 M2). Before that it is only loading: visitors of 28 to 31 Dec were told 53 times that the network was busy by pages that had asked for nothing in vain (small-fixes-1231). */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DeploymentGate } from "@/components/lean/app/ui";

afterEach(() => { cleanup(); vi.useRealTimers(); });
it("an ordinary slow load is only loading; the busy line after 8 s, gone once the page is ready", () => {
  vi.useFakeTimers();
  const { rerender } = render(<DeploymentGate error={null} ready={false}>page</DeploymentGate>);
  act(() => { vi.advanceTimersByTime(7_500); });
  expect(screen.getByTestId("lean-loading")).toHaveTextContent("Loading…");
  expect(screen.queryByTestId("lean-loading-slow")).toBeNull();
  act(() => { vi.advanceTimersByTime(1_000); });
  expect(screen.getByTestId("lean-loading-slow")).toHaveTextContent("The network is busy. Still trying.");
  rerender(<DeploymentGate error={null} ready>page</DeploymentGate>);
  expect(screen.queryByTestId("lean-loading-slow")).toBeNull();
  expect(screen.getByText("page")).toBeTruthy();
});
