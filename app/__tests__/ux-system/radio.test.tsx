// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
let at = "/"; vi.mock("next/navigation", () => ({ usePathname: () => at }));
import { Radio } from "@/components/lean/shell/Radio";
const made: { play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; onpause?: () => void }[] = [];
const sound = (works: boolean) => vi.stubGlobal("Audio", class { play = vi.fn(async () => { if (!works) throw new Error("no"); }); pause = vi.fn(() => { this.onpause?.(); }); onpause?: () => void; constructor() { made.push(this); } });
const press = async () => { await act(async () => { fireEvent.click(screen.getByTestId("radio")); }); };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); at = "/"; made.length = 0; });
describe("the radio", () => {
  it("loads nothing before the first press, goes on when one leaves the start page, and is gone once stopped there", async () => {
    sound(true); const r = render(<Radio />); expect(made).toHaveLength(0); await press(); expect(made).toHaveLength(1); expect(screen.getByTestId("radio").textContent).toBe("Stop radio");
    at = "/markets"; r.rerender(<Radio />); expect(screen.getByTestId("radio")).toBeTruthy(); await press(); expect(made[0].pause).toHaveBeenCalled(); expect(screen.queryByTestId("radio")).toBeNull();
  });
  it("is not on other pages by itself", () => { at = "/trade/x"; render(<Radio />); expect(screen.queryByTestId("radio")).toBeNull(); });
  it("says so when it cannot play, and when the browser stopped it", async () => {
    sound(false); render(<Radio />); await press(); expect(screen.getByTestId("radio").textContent).toBe("Radio cannot play"); cleanup();
    sound(true); render(<Radio />); await press(); act(() => made[1].onpause!()); expect(screen.getByTestId("radio").textContent).toBe("Radio");
  });
});
