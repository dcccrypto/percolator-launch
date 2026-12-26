// @vitest-environment happy-dom
/** Health and the liquidation price in one cell: a word, a bar with how much of the money is used, and the price with its distance, or why there is none. */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { HealthLine, usedPct } from "@/components/lean/app/PositionCells";
import type { LegHealth } from "@/lib/engine/leg-health-types";

const U = 1_000_000n, text = (id: string) => screen.getByTestId(id).textContent;
const h = (o: object = {}) => ({ legIndex: 0, market: "m", side: "long", status: "ok", basis: "account", equity: 95_400_000n, maintenance: 7_120_000n, liquidatable: false, bankrupt: false, liqPrice: null, liqDistanceBps: null, unknownReason: null, ...o }) as unknown as LegHealth;
afterEach(cleanup);

describe("liquidation price and health", () => {
  it("no price: said in words, and why one tap away", () => {
    render(<HealthLine h={h()} per={1n} live={null} />);
    const why = screen.getByTestId("portfolio-liq-why") as HTMLDetailsElement;
    expect(why.querySelector("summary")!.textContent).toContain("No liquidation price");
    expect(why.textContent).toContain("Your money covers all of it, down to a price of zero.");
    expect(why.open).toBe(false);
  });
  it("a price stays in the open with its distance", () => {
    render(<HealthLine h={h({ liqPrice: 95n * U, liqDistanceBps: 769n })} per={1n} live={null} />);
    expect(text("portfolio-health")).toContain("Liq. $95.00 7.7% away");
  });
  it("health is a word and a bar", () => {
    render(<HealthLine h={h()} per={1n} live={null} />);
    expect(text("portfolio-health")).toContain("Healthy"); expect(screen.getByRole("meter").getAttribute("aria-valuenow")).toBe("8");
    expect([usedPct(h({ liquidatable: true })), usedPct(h({ equity: 0n })), usedPct(h({ equity: 1n }))]).toEqual([100, 100, 100]);
  });
  it("not known is a dash, with no bar and no price", () => {
    render(<HealthLine h={null} per={1n} live={null} />);
    expect(text("portfolio-health")).toContain("–"); expect(screen.queryByRole("meter")).toBeNull();
  });
});
