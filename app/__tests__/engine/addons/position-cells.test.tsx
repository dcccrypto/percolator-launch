// @vitest-environment happy-dom
/** Health and the liquidation price of a position, the same on the trade page and in the portfolio: a word, and the price with its distance, or why there is none. */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { dangerOf, usedPct } from "@/components/lean/app/PositionCells";
import { DangerWord, distanceCol, liqOf, rangeOf, positionCols, worthCol } from "@/components/lean/app/terminal/Positions";
import type { PositionRow } from "@/components/lean/app/shared";
import type { LegHealth } from "@/lib/engine/leg-health-types";

const U = 1_000_000n, text = (id: string) => screen.getByTestId(id).textContent;
const h = (o: object = {}) => ({ legIndex: 0, market: "m", side: "long", status: "ok", basis: "account", equity: 95_400_000n, maintenance: 7_120_000n, liquidatable: false, bankrupt: false, liqPrice: null, liqDistanceBps: null, unknownReason: null, ...o }) as unknown as LegHealth;
afterEach(cleanup);

const row = (health: LegHealth | null, o: object = {}) => ({ key: "k", name: "RAY", side: "long", health, mm: null, live: null, ...o }) as unknown as PositionRow;
/** the cell of one column, as both pages draw it */
const cell = (id: string, r: PositionRow, per: bigint | null = 1n) => render(<>{positionCols({ rows: [r], closeOf: () => null, perOf: () => per, distance: [distanceCol([r], "lg", () => per)] }).find((c) => c.id === id)!.cell(r)}</>);

describe("liquidation price and health", () => {
  it("no price: said in a word, and why one tap away", () => {
    cell("liq", row(h())); expect(text("lean-position-liq")).toMatch(/^never/); expect(screen.getByTestId("lean-liq-why")).toBeTruthy();
    expect(liqOf(row(h()))).toMatchObject({ main: "never", none: true }); expect(liqOf(row(h()))!.sub).toContain("our money covers all of it, down to a price of zero");
  });
  it("a price stays in the open with its distance; in a unit that is not known it is a dash", () => {
    const at = row(h({ liqPrice: 95n * U, liqDistanceBps: 769n }));
    cell("liq", at); expect(text("lean-position-liq")).toContain("95.000"); expect(text("lean-position-liq")).toContain("7.7% away"); cleanup(); // written as on the ruler: no $, five digits from ten up
    cell("liq", at, null); expect(text("lean-position-liq")).not.toContain("95"); expect(text("lean-position-liq")).toContain("–");
  });
  it("health is a word, and how much of the money is used one tap away", () => {
    render(<DangerWord r={row(h())} />); expect(document.body.textContent).toBe(""); cleanup(); render(<DangerWord r={row(h({ status: "liquidatable", liquidatable: true }))} />); expect(text("lean-position-danger")).toBe("Can be liquidated now"); expect(document.body.textContent).toContain("100% of your money here is needed"); expect(usedPct(h())).toBe(8);
    expect([usedPct(h({ liquidatable: true })), usedPct(h({ equity: 0n })), usedPct(h({ equity: 1n }))]).toEqual([100, 100, 99]);
  });
  it("not known is a dash, with no word and no price", () => {
    cell("liq", row(null)); expect(text("lean-position-liq")).toBe("–"); expect(screen.queryByTestId("lean-position-health")).toBeNull(); cleanup();
    cell("liq", row(h({ liquidatable: true, status: "liquidatable" }))); expect(text("lean-position-liq")).toMatch(/^–/);
  });
  it("a price under a hundredth of the one now is 'near 0', as on the ruler, with no distance beside it; the line says the same figures", () => {
    const at = row(h({ liqPrice: 500n, liqDistanceBps: 9999n }), { live: { state: "live", px: 100n * U, at: 0 }, entry: 110n * U, item: { markPrice: 99n * U } }); cell("liq", at); expect(text("lean-position-liq")).toBe("near 0");
    expect(rangeOf(at, 1n)).toMatchObject({ now: 100, entry: 110, liq: 0.0005 }); expect(rangeOf(at, null)).toMatchObject({ now: null, entry: null, liq: undefined });
    expect(rangeOf(row(h(), { entry: null }), 1n)).toMatchObject({ now: null, entry: null, liq: null }); expect(rangeOf(row(null, { entry: null }), 1n).liq).toBeUndefined(); expect(rangeOf(row(h({ liquidatable: true }), { entry: null }), 1n).liq).toBeUndefined();
  });
  it("in danger the distance stays, and the word stands at the name, once", () => {
    const at = row(h({ status: "near", liqPrice: 95n * U, liqDistanceBps: 120n })); cell("liq", at); expect(text("lean-position-liq")).toContain("1.2% away"); expect(screen.queryByText(/close to liquidation/i)).toBeNull(); cleanup();
    cell("market", at); expect(screen.getAllByText(/close to liquidation/i)).toHaveLength(1);
  });
  it("entry and price in a unit that is not known are no numbers", () => {
    cell("entry", row(null, { entry: 90n * U, item: { markPrice: 100n * U } }), null); expect(document.body.textContent).toBe("–");
  });
  it("without a price there is no size, no profit and nothing one would get: dashes and a word, never a zero", () => {
    const at = row(h({ liqPrice: 60n * U }), { size: 2n * U, notional: 0n, pnl: -200n * U, entry: 100n * U, item: { markPrice: 0n, seat: { account: { equity: 0n, positions: [] } } } });
    cell("size", at); expect(text("lean-position-size")).toBe("–"); cleanup(); cell("profit", at); expect(text("lean-position-pnl")).toBe("–"); cleanup();
    cell("entry", at); expect(text("lean-position-entry")).toBe("100.00"); expect(text("lean-position-mark")).toBe("no price"); cleanup();
    render(<>{worthCol("lg").cell(at)}</>); expect(text("lean-position-money")).toBe("–"); cleanup(); cell("liq", at); expect(text("lean-position-liq")).toMatch(/^60\.000/);
  });
  it("funding that is split out in one row and not in another is said in the row; the same in all is said once over them", () => {
    const base = { item: { markPrice: 100n * U }, since: { pnl: 5n * U, bps: 100n } }, a = row(h(), base), b = row(h(), { ...base, key: "b", parts: { funding: 1n, net: 5n * U, priceMove: 5n * U, entryCost: null, fee: 0n } });
    const col = (rows: PositionRow[]) => positionCols({ rows, closeOf: () => null }).find((c) => c.id === "profit")!;
    expect([col([a]).label, col([b]).label, col([a, b]).label]).toEqual(["Profit before funding", "Profit", "Profit"]);
    render(<>{col([a, b]).cell(a)}</>); expect(text("lean-position-before-funding")).toBe(" before funding"); cleanup(); render(<>{col([a, b]).cell(b)}</>); expect(screen.queryByTestId("lean-position-before-funding")).toBeNull();
  });
  it("the live price is past the liquidation and the chain is not there yet: a word at the name, a short one in the cell, and the line does not call it a distance", () => {
    const at = row(h({ liqPrice: 60n * U }), { live: { state: "live", px: 55n * U, at: 0 }, entry: 100n * U, item: { markPrice: 100n * U } });
    expect(dangerOf(at)).toEqual({ word: "Price past liquidation", bad: true }); cell("market", at); expect(text("lean-position-danger")).toBe("Price past liquidation"); cleanup();
    cell("liq", at); expect(text("lean-position-liq")).toBe("60.000price past it"); cleanup(); cell("distance", at); expect(screen.getByRole("img").getAttribute("aria-label")).toMatch(/The price is past the liquidation\.$/);
    expect(dangerOf({ ...at, live: { state: "live", px: 61n * U, at: 0 } } as never)).toBeNull(); expect(dangerOf({ ...at, live: { state: "stopped", px: 55n * U, at: 0 } } as never)).toBeNull();
  });
  it("a market that is closing: the liquidation is not known, which is not 'never'; the record says why", () => {
    const at = row(h({ status: "unknown", unknownReason: "This market is closing: close the position here." }), { entry: null, item: { markPrice: 100n * U } });
    expect(liqOf(at)).toEqual({ main: "–", sub: null, none: false }); expect(rangeOf(at, 1n).liq).toBeUndefined(); cell("liq", at); expect(text("lean-position-liq")).not.toContain("never"); expect(screen.getByTestId("lean-position-liq").textContent).toContain("This market is closing"); cleanup();
    cell("distance", at); expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Liquidation not known.");
  });
  it("a price that has stopped is not called the price now", () => { cell("distance", row(h({ liqPrice: 60n * U }), { live: { state: "stopped", px: 100n * U, at: 0 }, entry: 110n * U, item: { markPrice: 100n * U } })); expect(screen.getByRole("img").getAttribute("aria-label")).toBe("Entry 10.0% above the last price. Liquidation 40.0% away."); });
});
