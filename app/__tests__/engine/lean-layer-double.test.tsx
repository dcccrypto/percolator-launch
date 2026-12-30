// @vitest-environment happy-dom
/** A double tap opens a sheet or a menu, and its second half does not shut it again. */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Dialog, Menu, Sheet } from "@/components/lean/kit/layer";
let now = 1_000; vi.spyOn(performance, "now").mockImplementation(() => now);
afterEach(() => { cleanup(); now += 10_000; });
const Page = ({ L }: { L: typeof Sheet }) => { const [open, setOpen] = useState(false); return <><button onClick={() => setOpen(true)}>Open</button><L open={open} onClose={() => setOpen(false)} title="T" testid="box">in it</L></>; };
it.each([["sheet", Sheet], ["dialog", Dialog]])("%s", (_, L) => {
  render(<Page L={L} />); fireEvent.click(screen.getByText("Open")); now += 60; fireEvent.click(screen.getByTestId("box-scrim")); expect(screen.queryByTestId("box")).not.toBeNull();
  now += 400; fireEvent.click(screen.getByTestId("box-scrim")); expect(screen.queryByTestId("box")).toBeNull();
  fireEvent.click(screen.getByText("Open")); now += 60; fireEvent.click(screen.getByTestId("box-scrim")); expect(screen.queryByTestId("box")).not.toBeNull(); // the second time too
  fireEvent.click(screen.getByLabelText("Close")); expect(screen.queryByTestId("box")).toBeNull(); // its own button always works
});
it("menu", () => {
  render(<Menu label="More" testid="menu" button={({ props }) => <button {...props}>More</button>}>in it</Menu>); const b = screen.getByText("More");
  fireEvent.click(b); now += 60; fireEvent.click(b); expect(screen.queryByTestId("menu")).not.toBeNull(); now += 400; fireEvent.click(b); expect(screen.queryByTestId("menu")).toBeNull();
});
