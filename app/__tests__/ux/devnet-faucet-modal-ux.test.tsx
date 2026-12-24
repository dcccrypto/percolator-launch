/** ux-1209 F1/F4: the Fund modal's SOL failure offers the address + web faucet, and the modal stays shut on /create. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

const nav = { pathname: "/trade/abc" };
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname, useRouter: () => ({ push: vi.fn() }) }));
const A = new PublicKey("3BeCeBqeXQspyANAwp946eDisWtgP6LRZP1dUHqZa8AW");
const B = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const wallet = { pk: A };
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: wallet.pk, connected: true }) }));
const state = {
  shouldShow: true, step: "sol", loading: false,
  error: "Solana's built-in devnet SOL faucet is closed. Get free devnet SOL at faucet.solana.com instead: copy your address below, paste it there, then come back. This window updates by itself when the SOL lands.",
  solBalance: 0, usdcBalance: 10000, solDone: false, usdcDone: true, depositDone: false, rateLimited: false, nextClaimAt: null,
  dismiss: vi.fn(), airdropSol: vi.fn(), airdropUsdc: vi.fn(), fundAll: vi.fn(), refreshBalances: vi.fn(),
};
vi.mock("@/hooks/useDevnetFaucet", () => ({ useDevnetFaucet: () => state }));

import { DevnetFaucetModal } from "@/components/devnet/DevnetFaucetModal";

describe("DevnetFaucetModal (ux-1209)", () => {
  beforeEach(() => { nav.pathname = "/trade/abc"; wallet.pk = A; state.solBalance = 0; });
  it("F1: a failed SOL step offers 'copy my address' and the web faucet, not our USDC-only page", () => {
    render(<DevnetFaucetModal />);
    expect(screen.getByTestId("faucet-copy-address").textContent).toMatch(/Copy my address \(3BeC…a8AW\)/);
    expect(screen.getByTestId("faucet-web-sol").getAttribute("href")).toBe("https://faucet.solana.com");
    expect(screen.queryByText(/Try our own faucet page/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/jsonrpc/);
  });
  it("council r1 #7: SOL stuck + USDC in -> the primary re-checks the balance instead of failing again; no duration promise; 'Get SOL'", () => {
    render(<DevnetFaucetModal />);
    const primary = screen.getByTestId("faucet-primary");
    expect(primary.textContent).toMatch(/I've added SOL: check again/);
    primary.click();
    expect(state.refreshBalances).toHaveBeenCalled();
    expect(state.fundAll).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toMatch(/15 seconds|Airdrop 2 SOL/);
  });
  it("council r2 F: 'Address copied' resets when the wallet changes", async () => {
    Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => {}) } });
    const view = render(<DevnetFaucetModal />);
    await act(async () => { fireEvent.click(screen.getByTestId("faucet-copy-address")); });
    expect(screen.getByTestId("faucet-copy-address").textContent).toMatch(/copied/i);
    wallet.pk = B;
    view.rerender(<DevnetFaucetModal />);
    expect(screen.getByTestId("faucet-copy-address").textContent).toMatch(/Copy my address \(B9X6…KnRf\)/);
  });
  it("council r2 NOTE: 0.05 SOL is not shown as SOL ready (a first trade needs its rent + fees)", () => {
    state.solBalance = 0.05;
    render(<DevnetFaucetModal />);
    expect(screen.getByTestId("faucet-primary").textContent).toMatch(/check again/);
  });
  it("F4: does not open on its own over the create wizard", () => {
    nav.pathname = "/create";
    const { container } = render(<DevnetFaucetModal />);
    expect(container.textContent).toBe("");
  });
});
