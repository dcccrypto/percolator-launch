// @vitest-environment happy-dom
/** Withdraw box: empty = withdraw everything; text that does not parse (or is 0) must disable the button, never fall through to a full withdrawal. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const withdraw = ended();
const owner = Keypair.generate().publicKey;
const account = { address: owner, owner, capital: 100_000_000n, lockedMargin: 0n, equity: 100_000_000n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n, positions: [] };
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({}), useLeanMarkets: () => ({ items: [], busy: null }),
  useLeanAccount: () => ({ actions: { busy: null, status: null, error: null, withdraw, deposit: vi.fn() }, wallet: owner, quoteDecimals: 6, tokenBalance: 5_000_000n, refresh: async () => {}, account }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
import { AccountPanel } from "@/components/lean/app/shared";
import { ended } from "./ended";

describe("account panel withdraw", () => {
  it("empty text withdraws all; '1.5' withdraws 1.5; 'abc', '1.2.3', '0' and a 7-decimal amount disable the button", () => {
    render(<AccountPanel />);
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
