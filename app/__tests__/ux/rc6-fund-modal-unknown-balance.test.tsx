/**
 * RC6 #1: a fresh wallet never waits without an action. If the balances are still unknown 5 s after
 * connect (reads 429 or never answer), the Fund modal opens with "—" for both balances and a
 * "Check again" button that reads again. Reads that never resolve are the worst case.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

const pk = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const rpc = { mode: "hang" as "hang" | "429" | "ok" };
const reply = async (ok: unknown) => {
  if (rpc.mode === "hang") return new Promise(() => {});
  if (rpc.mode === "429") throw new Error("429 Too Many Requests: max usage reached");
  return ok;
};
const conn = {
  getBalance: vi.fn(() => reply(0)),
  getTokenAccountBalance: vi.fn(() => reply({ value: { amount: "0" } })),
};
const portfolio = { positions: [] as unknown[], loading: true, error: null as string | null };
vi.mock("next/navigation", () => ({ usePathname: () => "/trade/abc", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: pk, connected: true }), useConnectionCompat: () => ({ connection: conn }) }));
vi.mock("@/hooks/usePortfolio", () => ({ usePortfolio: () => portfolio, isOpenPosition: (p: { open?: boolean }) => !!p.open }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), getConfig: () => ({ testUsdcMint: "So11111111111111111111111111111111111111112" }) }));

import { DevnetFaucetModal } from "@/components/devnet/DevnetFaucetModal";

beforeEach(() => { vi.useFakeTimers(); rpc.mode = "hang"; portfolio.loading = true; portfolio.error = null; portfolio.positions = []; conn.getBalance.mockClear(); process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet"; localStorage.clear(); });
afterEach(() => vi.useRealTimers());
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

describe("fresh wallet, balances unknown", () => {
  for (const mode of ["hang", "429"] as const) {
    it(`reads that ${mode === "hang" ? "never answer" : "429"}: closed at 4 s, open at 5 s with — and Check again`, async () => {
      rpc.mode = mode;
      render(<DevnetFaucetModal />);
      await tick(4_000);
      expect(screen.queryByRole("dialog")).toBeNull();
      await tick(1_200);
      expect(screen.getByRole("dialog")).toBeTruthy();
      const dlg = screen.getByRole("dialog");
      expect(dlg.textContent).toMatch(/SOL\s*—/);
      expect(dlg.textContent).toMatch(/USDC\s*—/);
      const again = screen.getByTestId("faucet-check-again");
      expect(again.textContent).toMatch(/check again/i);
      const before = conn.getBalance.mock.calls.length;
      rpc.mode = "ok";
      portfolio.loading = false; // the position scan answers once the RPC does
      await act(async () => { fireEvent.click(again); await vi.advanceTimersByTimeAsync(10); });
      expect(conn.getBalance.mock.calls.length).toBeGreaterThan(before);
      expect(screen.getByRole("dialog").textContent).toMatch(/0\.0000 SOL/); // the real balance replaces the dash
      expect(screen.queryByTestId("faucet-check-again")).toBeNull();
    });
  }

  it("a balance that arrives before 5 s keeps the old behaviour (no early modal, no timer)", async () => {
    rpc.mode = "ok";
    portfolio.loading = false;
    render(<DevnetFaucetModal />);
    await tick(100);
    expect(screen.getByRole("dialog").textContent).toMatch(/0\.0000 SOL/); // 0 SOL: opens as before
    expect(screen.queryByTestId("faucet-check-again")).toBeNull();
  });

  it("a wallet with a known open position is never covered by the unknown-balance modal", async () => {
    portfolio.loading = false;
    portfolio.positions = [{ open: true }];
    render(<DevnetFaucetModal />);
    await tick(6_000);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
