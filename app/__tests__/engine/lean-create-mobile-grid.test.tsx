// @vitest-environment happy-dom
/**
 * ui-polish-1223: on a 390 px phone /create scrolled sideways (+256 px). The two-column grid had no column template below the lg breakpoint, so its single
 * implicit column took its content's width (a long select option / table row) instead of the screen's. The fix is grid-cols-1 (minmax(0,1fr)) on the grid.
 * happy-dom has no layout, so this test pins the class; the pixel check is walk/walk.mjs on the deployed page (scrollWidth 390 at 390 px).
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";

vi.mock("@/components/lean/addons/CreateMarketPanel", () => ({ CreateMarketPanel: () => <div data-testid="stub-create-panel" /> }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ error: null, adapter: {}, addons: { loaded: true, ctx: {}, caps: { createMarket: true } } }) }));
import LeanCreate from "@/components/lean/app/pages/LeanCreate";
afterEach(cleanup);

describe("/create layout on a phone", () => {
  it("the two-column grid is one minmax(0,1fr) column below lg and two columns from lg", () => {
    render(<LeanCreate />);
    const grid = screen.getByTestId("lean-create-grid");
    expect(grid.className).toContain("grid-cols-1");
    expect(grid.className).toContain("lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]");
  });
});
