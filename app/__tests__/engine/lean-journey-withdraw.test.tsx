// @vitest-environment happy-dom
/** Withdraw box: empty = withdraw everything; text that does not parse (or is 0) must disable the button, never fall through to a full withdrawal. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const withdraw = ended();
const owner = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: owner }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({}) }));
vi.mock("@/components/lean/addons/AddonsSection", () => ({ AddonsSection: () => null }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({
  useLeanAdapter: () => ({ adapter: { capabilities: {} }, info: { quoteDecimals: 6, quoteMint: Keypair.generate().publicKey, cluster: "devnet" }, error: null, connection: {} }),
  useLeanData: () => ({
    markets: [], tokenBalance: 5_000_000n, refresh: async () => {}, lp: null,
    account: { address: owner, owner, capital: 100_000_000n, lockedMargin: 0n, equity: 100_000_000n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n, positions: [] },
  }),
  useLeanActions: () => ({ busy: null, status: null, error: null, withdraw, deposit: vi.fn(), open: vi.fn(), close: vi.fn(), closeAccount: vi.fn() }),
}));
import { LeanJourney } from "@/components/lean/LeanJourney";
import { ended } from "./ended";

describe("LeanJourney withdraw", () => {
  it("empty text withdraws all; '1.5' withdraws 1.5; 'abc', '1.2.3', '0' and a 7-decimal amount disable the button", () => {
    render(<LeanJourney />);
    const input = screen.getByTestId("lean-withdraw-input"), btn = screen.getByTestId("lean-withdraw-submit") as HTMLButtonElement;
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn); expect(withdraw).toHaveBeenLastCalledWith(undefined, expect.any(Function));
    fireEvent.change(input, { target: { value: "1.5" } });
    expect(btn.disabled).toBe(false);
    fireEvent.click(btn); expect(withdraw).toHaveBeenLastCalledWith(1_500_000n, expect.any(Function));
    withdraw.mockClear();
    for (const bad of ["abc", "1.2.3", "0", "1.1234567", "-1"]) {
      fireEvent.change(input, { target: { value: bad } });
      expect(btn.disabled, bad).toBe(true);
      fireEvent.click(btn);
    }
    expect(withdraw).not.toHaveBeenCalled();
  });
});
