// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { LeverSlider } from "@/components/lean/addons/LeverSlider";

afterEach(cleanup);
it.each([[4n, "under 0.1×"], [32n, "0.3×"], [70n, "0.7×"], [null, "1×"]])("a vault with hardly any room: leverage of %s hundredths is said as %s, never as 1×", (now, said) => {
  render(<LeverSlider max={0} market={5} chosen={1} now={now} over={false} disabled={false} why={() => ""} none="No leverage here right now." onPick={() => {}} />);
  expect(screen.getByTestId("seat-lever-now").textContent).toBe(said); expect(screen.getByTestId("seat-lever-none-short").textContent).toBe(`Only ${said} now`);
});
