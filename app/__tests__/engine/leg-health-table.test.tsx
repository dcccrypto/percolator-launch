/** The positions table shows each position's own health and liquidation price, labels the account figure, and warns when one leg is at risk while the account looks fine. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { SIDE, STATUS, K_SCALE, type MktState, type PflState } from "@percolator/lean";
import { moveMarketTo, portfolioHealth, type HealthInput } from "@/lib/engine/leg-health";
import type { EngineAccount, EnginePosition } from "@/lib/engine/types";

const E6 = 1_000_000n;
const mkt = (key: string, id: bigint): MktState => ({
  key, marketId: id, status: STATUS.ACTIVE, markPrice: 100n * E6, lastOracleSlot: 1000n, maxStaleness: 100n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, maxMoveBps: 100n, minMm: 0n, maxFrontBps: 0n,
  realizedPool: 0n, insurance: 0n, insFronted: 0n, totalPosPnl: 0n, oiLong: 1000n * E6, oiShort: 1000n * E6, rawBasisLong: 1000n * E6, rawBasisShort: 1000n * E6, adlLong: 1_000_000n, adlShort: 1_000_000n,
  kLong: 5n * K_SCALE, kShort: 5n * K_SCALE, activeLegs: 2n, buffer: 0n, cumFronted: 0n, cumRepaid: 0n, cumBadDebtPaid: 0n,
} as MktState);
const leg = (index: number, side: number, market: string, id: bigint) => ({ index, side, market, marketId: id, rawBasis: 2n * E6, entryK: 5n * K_SCALE, posPnl: 0n, cachedMm: 5n * E6, cachedIm: 10n * E6, lastRefreshSlot: 1000n, lockedMm: 5n * E6, bankruptMark: 0 });
const pf: PflState = { key: "P", owner: "O", dex: "D", capital: 15n * E6, totalLockedMm: 10n * E6, totalMm: 10n * E6, totalIm: 20n * E6, legs: [leg(0, SIDE.LONG, "MB", 1n), leg(1, SIDE.SHORT, "ME", 2n)] };
const state: HealthInput = {
  portfolio: pf, curSlot: 1001n,
  markets: new Map(["MB", "ME"].map((k, i) => [k, moveMarketTo({ ...mkt(k, BigInt(i + 1)), totalPosPnl: 100n * E6 }, 91n * E6, 1001n)])),
};
const h = portfolioHealth(state);
const pos = (sym: string, hl: (typeof h.legs)[number]): EnginePosition => ({ marketId: sym, symbol: sym, side: hl.side, size: 2n * E6, rawSize: 2n * E6, notional: 182n * E6, unsettledPnl: 0n, bookedPnl: 0n, pnl: hl.side === "long" ? -18n * E6 : 18n * E6, maintenanceMargin: hl.maintenance, health: hl, marketAddress: hl.market });
const account = {
  address: PublicKey.default, owner: PublicKey.default, capital: 17n * E6, lockedMargin: 9n * E6, equity: 25n * E6, totalMaintenanceMargin: 9_100_000n, totalInitialMargin: 18_200_000n,
  positions: [pos("BTC", h.legs[0]), pos("ETH", h.legs[1])], health: { account: h.account, hidden: h.hidden }, healthState: state,
} as EngineAccount;

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ wallet: PublicKey.default, account, actions: { busy: null, status: null, error: null, close: async () => {}, deposit: async () => {}, withdraw: async () => {} }, quoteDecimals: 6, tokenBalance: 0n, refresh: async () => {} }),
  useLeanMarkets: () => ({ items: [], busy: null, status: null, actionError: null, closePosition: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false }),
}));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));

import { PositionsTable, AccountPanel } from "@/components/lean/app/shared";

describe("positions table (the #265 hedged case)", () => {
  it("warns that BTC can be liquidated while the account shows $25 of equity", () => {
    render(<PositionsTable />);
    const warn = screen.getByTestId("lean-hidden-risk");
    expect(warn.textContent).toContain("A position can be liquidated even though your account looks fine");
    const line = within(warn).getAllByTestId("lean-hidden-risk-line");
    expect(line).toHaveLength(1);
    expect(line[0].textContent).toContain("BTC long can be liquidated right now");
    expect(line[0].textContent).toContain("$25.00");
  });
  it("each row carries its own health and liquidation price", () => {
    render(<PositionsTable />);
    const rows = screen.getAllByTestId("lean-position-row");
    expect(rows.map((r) => r.getAttribute("data-health"))).toEqual(["liquidatable", "ok"].map((x, i) => h.legs[i].status === "unknown" ? "unknown" : h.legs[i].status));
    const btc = rows[0];
    expect(within(btc).getByTestId("lean-position-health").textContent).toContain("Can be liquidated now");
    expect(within(btc).getByTestId("lean-position-health").textContent).toContain("$2.45 of $4.55 needed");
    expect(within(btc).getByTestId("lean-position-liq").textContent).toMatch(/\$\d+\.\d\d/);
  });
  it("the account figure is labelled for what it is", () => {
    render(<AccountPanel compact />);
    expect(screen.getByText("Account equity (all positions)")).toBeTruthy();
    expect(screen.getByText("Total maint. margin (all positions)")).toBeTruthy();
    expect(screen.getByTestId("lean-equity").textContent).toContain("25.00");
  });
});
