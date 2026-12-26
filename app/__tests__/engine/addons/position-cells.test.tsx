// @vitest-environment happy-dom
/** Health and the liquidation price of a position, the same on the trade page and in the portfolio: a word, and the price with its distance, or why there is none. */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { usedPct } from "@/components/lean/app/PositionCells";
import { HealthWord, liqOf, positionCols } from "@/components/lean/app/terminal/Positions";
import type { PositionRow } from "@/components/lean/app/shared";
import type { LegHealth } from "@/lib/engine/leg-health-types";

const U = 1_000_000n, text = (id: string) => screen.getByTestId(id).textContent;
const h = (o: object = {}) => ({ legIndex: 0, market: "m", side: "long", status: "ok", basis: "account", equity: 95_400_000n, maintenance: 7_120_000n, liquidatable: false, bankrupt: false, liqPrice: null, liqDistanceBps: null, unknownReason: null, ...o }) as unknown as LegHealth;
afterEach(cleanup);

const row = (health: LegHealth | null, o: object = {}) => ({ key: "k", name: "RAY", side: "long", health, mm: null, live: null, ...o }) as unknown as PositionRow;
/** the cell of one column, as both pages draw it */
const cell = (id: string, r: PositionRow, per: bigint | null = 1n) => render(<>{positionCols({ closeOf: () => null, perOf: () => per }).find((c) => c.id === id)!.cell(r)}</>);

describe("liquidation price and health", () => {
  it("no price: said in a word, and why one tap away", () => {
    cell("liq", row(h())); expect(text("lean-position-liq")).toMatch(/^None/); expect(screen.getByTestId("lean-liq-why")).toBeTruthy();
    expect(liqOf(row(h()))).toMatchObject({ main: "None", none: true }); expect(liqOf(row(h()))!.sub).toContain("our money covers all of it, down to a price of zero");
  });
  it("a price stays in the open with its distance; in a unit that is not known it is a dash", () => {
    const at = row(h({ liqPrice: 95n * U, liqDistanceBps: 769n }));
    cell("liq", at); expect(text("lean-position-liq")).toContain("$95.00"); expect(text("lean-position-liq")).toContain("7.7% away"); cleanup();
    cell("liq", at, null); expect(text("lean-position-liq")).not.toContain("95"); expect(text("lean-position-liq")).toContain("–");
  });
  it("health is a word, and how much of the money is used one tap away", () => {
    render(<HealthWord h={h()} testid="w" />); expect(text("w")).toContain("Healthy"); expect(usedPct(h())).toBe(8);
    expect([usedPct(h({ liquidatable: true })), usedPct(h({ equity: 0n })), usedPct(h({ equity: 1n }))]).toEqual([100, 100, 100]);
  });
  it("not known is a dash, with no word and no price", () => {
    cell("health", row(null)); expect(text("lean-position-health")).toBe("–"); cleanup(); cell("liq", row(null)); expect(text("lean-position-liq")).toBe("–");
  });
  it("entry and price in a unit that is not known are no numbers", () => {
    cell("entry", row(null, { entry: 90n * U, item: { markPrice: 100n * U } }), null); expect(document.body.textContent).toBe("–");
  });
});
