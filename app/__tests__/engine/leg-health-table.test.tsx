/** The positions table shows each position's own health and liquidation price, labels the account figure, and warns when one leg is at risk while the account looks fine. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { portfolioHealth } from "@/lib/engine/leg-health";
import type { EngineAccount, EnginePosition } from "@/lib/engine/types";
import { E6, market, state as hedged } from "./helpers/hedged";

/** both markets fell from $100 to $91: the long is past its own floor while the account still shows $25 */
const state = hedged({ mb: market(1n, 91n * E6), me: market(2n, 91n * E6) });
const h = portfolioHealth(state);
const pos = (sym: string, hl: (typeof h.legs)[number]): EnginePosition => ({ marketId: sym, symbol: sym, side: hl.side, size: 2n * E6, rawSize: 2n * E6, notional: 182n * E6, unsettledPnl: 0n, bookedPnl: 0n, pnl: hl.side === "long" ? -18n * E6 : 18n * E6, maintenanceMargin: hl.maintenance, health: hl, marketAddress: hl.market });
const account = {
  address: PublicKey.default, owner: PublicKey.default, capital: 17n * E6, lockedMargin: 9n * E6, equity: 25n * E6, totalMaintenanceMargin: 9_100_000n, totalInitialMargin: 18_200_000n,
  positions: [pos("BTC", h.legs[0]), pos("ETH", h.legs[1])], health: { account: h.account, hidden: h.hidden }, healthState: state,
} as EngineAccount;

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ addons: {} }),
  useLeanAccount: () => ({ wallet: PublicKey.default, account, actions: { busy: null, status: null, error: null, close: async () => {}, deposit: async () => {}, withdraw: async () => {} }, quoteDecimals: 6, tokenBalance: 0n, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: [], busy: null, status: null, actionError: null, closePosition: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false }),
}));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));

import { AccountPanel } from "@/components/lean/app/shared";
import { PositionsTable } from "./helpers/positions";

describe("positions table (the #265 hedged case)", () => {
  it("warns that BTC can be liquidated while the account shows $25 of equity", () => {
    render(<PositionsTable />);
    const warn = screen.getByTestId("lean-hidden-risk");
    expect(warn.textContent).toContain("A position can be liquidated even though your account looks fine");
    const line = within(warn).getAllByTestId("lean-hidden-risk-line");
    expect(line[0].textContent).toContain("BTC long can be liquidated now");
    expect(line[0].textContent).toContain("This position has $2.45, below its minimum of $2.73.");
    // last: the short is not a hidden risk, its account figure falls with the move that would liquidate it
    expect(line).toHaveLength(1);
  });
  it("each row carries its own health and liquidation price", () => {
    render(<PositionsTable />);
    const rows = screen.getAllByTestId("lean-position-row");
    expect(rows.map((r) => r.getAttribute("data-health"))).toEqual(["liquidatable", "near"]);
    const btc = rows[0];
    expect(within(btc).getByTestId("lean-position-health").textContent).toContain("Can be liquidated now");
    expect(within(btc).getByTestId("lean-position-health").textContent).toContain("Position: $2.45, minimum $2.73");
    expect(within(btc).getByTestId("lean-position-liq").textContent).toMatch(/\$\d+\.\d\d/);
  });
  it("the account figure is labelled for what it is", () => {
    render(<AccountPanel compact />);
    expect(screen.getByText("Account equity (all positions)")).toBeTruthy();
    expect(screen.getByText("Total maint. margin (all positions)")).toBeTruthy();
    expect(screen.getByTestId("lean-equity").textContent).toContain("25.00");
  });
});
