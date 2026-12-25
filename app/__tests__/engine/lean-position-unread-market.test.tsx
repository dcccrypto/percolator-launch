// @vitest-environment happy-dom
/** A position the account read shows while the market list could not read the wallet: it is still closed on its market. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair, type PublicKey } from "@solana/web3.js";
const h = vi.hoisted(() => ({ items: [] as unknown[], account: null as unknown, closed: [] as unknown[] }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanMarkets: () => ({ items: h.items, busy: null, status: null, actionError: null, nameOf: (x: { label: string }) => x.label, closePosition: async (k: unknown) => { h.closed.push(k); } }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: Keypair.generate().publicKey, account: h.account }),
  useLeanAppFaucet: () => ({}), useLeanApp: () => ({ addons: { ctx: null } }),
}));
vi.mock("@/hooks/lean/useIndexStats", () => ({ useIndexStats: () => ({ forMarket: () => null, volumeOf: () => null }) }));
import { PositionsTable } from "@/components/lean/app/shared";
import { foreignMarketLabel } from "@/lib/engine/lean";
afterEach(cleanup);

describe("a live position while the market list did not get the wallet's account", () => {
  it("is not called 'wind-down only'", () => {
    const market = Keypair.generate().publicKey;
    h.items = [{ address: market, label: "SOL", markPrice: 100_000_000n, riskCfg: Keypair.generate().publicKey, position: null, walletUnknown: true, funding: { kind: "none" } }];
    h.account = { address: Keypair.generate().publicKey, positions: [{ marketId: foreignMarketLabel(market), symbol: "SOL", side: "long", size: 1_000_000n, rawSize: 1_000_000n, notional: 100_000_000n, pnl: 0n, maintenanceMargin: 0n, marketAddress: market.toBase58(), noMatcher: true }] };
    render(<PositionsTable />);
    const row = screen.getByTestId("lean-position-row");
    expect(row.textContent).not.toContain("wind-down only"); fireEvent.click(screen.getByTestId("lean-position-close")); expect(h.closed).toEqual([(h.items[0] as { riskCfg: PublicKey }).riskCfg]);
  });
});
