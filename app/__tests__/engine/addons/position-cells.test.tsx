// @vitest-environment happy-dom
/** A position's figures at a glance, with the rest one tap away: the result by its parts, "None" for no liquidation price, health as a bar. */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { HealthCell, LiqCell, PnlBreakdown, usedPct } from "@/components/lean/app/PositionCells";
import type { LegHealth } from "@/lib/engine/leg-health-types";

const U = 1_000_000n, text = (id: string) => screen.getByTestId(id).textContent;
const h = (o: object = {}) => ({ legIndex: 0, market: "m", side: "long", status: "ok", basis: "account", equity: 95_400_000n, maintenance: 7_120_000n, liquidatable: false, bankrupt: false, liqPrice: null, liqDistanceBps: null, unknownReason: null, ...o }) as unknown as LegHealth;
afterEach(cleanup);

describe("the result by its parts", () => {
  it("the figure is the net, and says so; each part is there", () => {
    render(<PnlBreakdown p={{ priceMove: -U, entryCost: 700_000n, fee: 100_000n, funding: -200_000n, net: -2n * U, paid: 100n * U }} />);
    const shut = screen.getByTestId("lean-pnl-parts").querySelector("summary")!.textContent;
    expect(shut).toBe("-$2.00ⓘ-2.00% net");
    expect([text("pnl-move"), text("pnl-entry"), text("pnl-fee"), text("pnl-funding"), text("pnl-net")]).toEqual(["-$1.00", "-$0.70", "-$0.10", "-$0.20", "-$2.00"]);
  });
  it("funding that is not known is said, not shown as nothing", () => {
    render(<PnlBreakdown p={{ priceMove: -U, entryCost: null, fee: 100_000n, funding: null, net: -1_100_000n, paid: 100n * U }} />);
    expect(screen.getByTestId("lean-pnl-parts").querySelector("summary")!.textContent).toBe("-$1.10ⓘ-1.10% before funding");
    expect(text("pnl-funding")).toBe("not known"); expect(screen.queryByTestId("pnl-entry")).toBeNull(); expect(text("lean-pnl-parts")).toContain("Price since your fill");
  });
});

describe("liquidation price and health", () => {
  it("no price: the word None, and why one tap away", () => {
    render(<LiqCell h={h()} per={1n} />);
    expect(screen.getByTestId("lean-liq-why").querySelector("summary")!.textContent).toBe("Noneⓘ");
    expect(text("lean-liq-why")).toContain("Your money covers all of it, down to a price of zero.");
    expect((screen.getByTestId("lean-liq-why") as HTMLDetailsElement).open).toBe(false);
  });
  it("a price stays in the open with its distance", () => { const r = render(<LiqCell h={h({ liqPrice: 95n * U, liqDistanceBps: 769n })} per={1n} />); expect(r.container.textContent).toBe("$95.007.7% from the price"); });
  it("health is a word and a bar; the dollars are behind it", () => {
    render(<HealthCell h={h()} />);
    const shut = screen.getByTestId("lean-health-more").querySelector("summary")!;
    expect(shut.textContent).toBe("Healthyⓘ8% used"); expect(shut.querySelector("[role=meter]")!.getAttribute("aria-valuenow")).toBe("8");
    expect(text("lean-health-more")).toContain("Account: $95.40 of $7.12 needed");
    expect([usedPct(h({ liquidatable: true })), usedPct(h({ equity: 0n })), usedPct(h({ equity: 1n }))]).toEqual([100, 100, 100]);
  });
});
