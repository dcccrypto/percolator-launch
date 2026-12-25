// @vitest-environment happy-dom
/** A market with a stale oracle is shown as paused and cannot be opened; a live one is unchanged; unknown age claims nothing. */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { isMarketPaused } from "@/lib/engine/market-paused";

const mk = (symbol: string, age: bigint | null, max = 600n, status: "active" | "winddown" = "active") => ({
  id: symbol, symbol, address: Keypair.generate().publicKey, status, markPrice: 1_000_000n, oracleAgeSlots: age, maxStalenessSlots: max,
  imBps: 1000n, mmBps: 500n, tradeFeeBps: 5n, oiLong: 0n, oiShort: 0n,
});
let markets = [mk("LIVE", 100n), mk("OLD", 2800n)];
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: Keypair.generate().publicKey }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/components/lean/addons/AddonsSection", () => ({ AddonsSection: () => null, LimitsSection: () => null, hasLimits: () => false }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({ enabled: false }) }));
vi.mock("@/components/lean/HistoryPanel", () => ({ LeanHistory: () => null }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({
  useLeanAdapter: () => ({ adapter: { capabilities: {} }, info: { quoteDecimals: 6, quoteMint: Keypair.generate().publicKey, cluster: "devnet" }, error: null, connection: {} }),
  useLeanData: () => ({ markets, tokenBalance: 0n, refresh: async () => {}, lp: null, account: { capital: 5_000_000n, equity: 5_000_000n, totalMaintenanceMargin: 0n, positions: [] } }),
  useLeanActions: () => ({ busy: null, status: null, error: null, withdraw: vi.fn(), deposit: vi.fn(), open: vi.fn(), close: vi.fn(), closeAccount: vi.fn() }),
}));
import { LeanJourney } from "@/components/lean/LeanJourney";

describe("isMarketPaused", () => {
  it("true only for an active market older than maxStaleness", () => {
    expect(isMarketPaused(mk("A", 601n))).toBe(true);
    expect(isMarketPaused(mk("A", 600n))).toBe(false);
    expect(isMarketPaused(mk("A", null))).toBe(false);
    expect(isMarketPaused(mk("A", 9999n, 0n))).toBe(false);
    expect(isMarketPaused(mk("A", 9999n, 600n, "winddown"))).toBe(false);
  });
});
describe("LeanJourney paused markets", () => {
  it("the table says Paused for the stale market only, and the select marks it", () => {
    markets = [mk("LIVE", 100n), mk("OLD", 2800n)];
    render(<LeanJourney />);
    expect(screen.getByTestId("lean-market-status-OLD").textContent).toContain("Paused");
    expect(screen.getByTestId("lean-market-status-LIVE").textContent).toBe("active");
    const opts = Array.from((screen.getByTestId("lean-market-select") as HTMLSelectElement).options).map((o) => o.text);
    expect(opts).toEqual(["LIVE", "OLD (paused)"]);
  });
  it("opening is disabled and explained when the selected market is paused", () => {
    markets = [mk("OLD", 2800n)];
    render(<LeanJourney />);
    expect(screen.getByTestId("lean-market-paused").textContent).toContain("A position can close at the last price if the pool can take it.");
    expect((screen.getByTestId("lean-open-submit") as HTMLButtonElement).disabled).toBe(true);
  });
  it("no paused note on a live market", () => {
    markets = [mk("LIVE", 100n)];
    render(<LeanJourney />);
    expect(screen.queryByTestId("lean-market-paused")).toBeNull();
  });
});
