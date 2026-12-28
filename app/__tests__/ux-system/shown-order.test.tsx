// @vitest-environment jsdom
import { act, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { showOrder, useShownOrder, type ShownOrder } from "@/components/lean/addons/seat-ticket/shown";

const order: ShownOrder = { market: "A", side: "long", stage: "typed", entry: { price: 0.1174, text: "0.1174" }, liq: "none", haveAt: null, lever: null };
const See = ({ m }: { m: string }) => <p data-testid={m}>{useShownOrder(m)?.entry?.text ?? "none"}</p>;
describe("the order the ruler shows", () => {
  it("is the box's, of its own market only, and goes with it", () => {
    render(<><See m="A" /><See m="B" /></>);
    expect(screen.getByTestId("A").textContent).toBe("none");
    act(() => showOrder(order));
    expect([screen.getByTestId("A").textContent, screen.getByTestId("B").textContent]).toEqual(["0.1174", "none"]);
    act(() => showOrder(null));
    expect(screen.getByTestId("A").textContent).toBe("none");
  });
});
