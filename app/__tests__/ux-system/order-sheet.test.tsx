// @vitest-environment jsdom
/** The order on a phone: a sheet under the chart that knows how much of the window can be seen, keeps what was typed, and gives the focus back. */
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OrderSheet, useSeen } from "@/components/lean/app/terminal/OrderSheet";

const view = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
beforeEach(() => { Object.assign(view, { height: 800, offsetTop: 0 }); vi.stubGlobal("visualViewport", view); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const Page = ({ over = false }: { over?: boolean }) => { const [open, setOpen] = useState(false), seen = useSeen(open); return <><button onClick={() => setOpen(true)}>Long</button><p data-testid="seen">{seen ? `${seen.top} ${seen.height} ${seen.tight}` : "none"}</p>{over ? <div role="dialog" aria-modal="true">over it</div> : null}<OrderSheet open={open} tight={!!seen?.tight} title="Long WIF" onClose={() => setOpen(false)}><input aria-label="Amount" /></OrderSheet></>; };
const openIt = () => { const b = screen.getByText("Long"); b.focus(); fireEvent.click(b); return b; }, sheet = () => screen.getByTestId("ticket-sheet");

describe("the order sheet", () => {
  it("takes the part of the window over the keyboard, and says when that is little", () => {
    render(<Page />); expect(screen.getByTestId("seen").textContent).toBe("none"); openIt();
    expect(screen.getByTestId("seen").textContent).toBe("0 800 false"); expect(sheet().hasAttribute("data-tight")).toBe(false);
    act(() => { Object.assign(view, { height: 460, offsetTop: 40 }); view.dispatchEvent(new Event("resize")); });
    expect(screen.getByTestId("seen").textContent).toBe("40 460 true"); expect(sheet().hasAttribute("data-tight")).toBe(true);
  });
  it("closes with its button and with Escape, keeps what was typed and gives the focus back", () => {
    render(<Page />); const b = openIt(); expect(document.activeElement).toBe(sheet());
    fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "100" } });
    fireEvent.click(screen.getByTestId("ticket-sheet-close")); expect(sheet().hidden).toBe(true); expect(screen.queryByTestId("ticket-sheet-close")).toBeNull(); expect(document.activeElement).toBe(b);
    openIt(); expect((screen.getByLabelText("Amount") as HTMLInputElement).value).toBe("100"); fireEvent.keyDown(document, { key: "Escape" }); expect(sheet().hidden).toBe(true);
  });
  it("leaves Escape to a window that lies over it", () => { render(<Page over />); openIt(); fireEvent.keyDown(document, { key: "Escape" }); expect(sheet().hidden).toBe(false); });
});
