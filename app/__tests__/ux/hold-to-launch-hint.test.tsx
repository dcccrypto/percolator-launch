/** ux-1209 F12: a click (press + immediate release) on "Hold to launch" now says to keep holding; nothing launches. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { HoldToLaunch } from "@/components/create/HoldToLaunch";

describe("HoldToLaunch early release (F12)", () => {
  it("shows the keep-holding hint after a plain click and does not launch", async () => {
    window.matchMedia = window.matchMedia ?? ((() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never);
    const onLaunch = vi.fn();
    render(<HoldToLaunch onLaunch={onLaunch} />);
    const btn = screen.getByTestId("wizard-launch");
    await act(async () => { fireEvent.mouseDown(btn); fireEvent.mouseUp(btn); });
    expect(screen.getByTestId("hold-launch-hint").textContent).toMatch(/keep holding/i);
    expect(onLaunch).not.toHaveBeenCalled();
  });
  it("shows no hint before any press", () => {
    render(<HoldToLaunch onLaunch={vi.fn()} />);
    expect(screen.queryByTestId("hold-launch-hint")).toBeNull();
  });
});
