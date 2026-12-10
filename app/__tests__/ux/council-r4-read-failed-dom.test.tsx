/**
 * Council ux1209-4038 r3 #4 (E2) + #5, asserted on the rendered DOM:
 *  - inside the open Fund modal a failed balance read shows the plain line, and a good read removes it;
 *  - the plain line never replaces another step's message (a USDC claim limit stays on screen).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

const pk = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const rpc = { fail: false };
const conn = {
  getBalance: vi.fn(async () => { if (rpc.fail) throw new Error("429 Too Many Requests: max usage reached"); return 0; }),
  getTokenAccountBalance: vi.fn(async () => { if (rpc.fail) throw new Error("429 Too Many Requests"); return { value: { amount: "0" } }; }),
};
vi.mock("next/navigation", () => ({ usePathname: () => "/trade/abc", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: pk, connected: true }), useConnectionCompat: () => ({ connection: conn }) }));
vi.mock("@/hooks/usePortfolio", () => ({ usePortfolio: () => ({ positions: [], loading: false, error: null }), isOpenPosition: () => false }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<typeof import("@/lib/config")>()), getConfig: () => ({ testUsdcMint: "So11111111111111111111111111111111111111112" }) }));

import { DevnetFaucetModal } from "@/components/devnet/DevnetFaucetModal";
import { useDevnetFaucet, BALANCE_READ_FAILED_COPY } from "@/hooks/useDevnetFaucet";

const poll = async () => { await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await new Promise((r) => setTimeout(r, 30)); }); };

beforeEach(() => { rpc.fail = false; process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet"; localStorage.clear(); });

describe("read-failed line (DOM)", () => {
  it("E2: shows in the open Fund modal while the read fails, and is gone after the next good read", async () => {
    render(<DevnetFaucetModal />);
    await act(async () => { await new Promise((r) => setTimeout(r, 60)); });
    expect(screen.getByRole("dialog")).toBeTruthy(); // 0 SOL: the modal is open
    expect(document.body.textContent).not.toContain(BALANCE_READ_FAILED_COPY);
    rpc.fail = true; await poll();
    expect(document.body.textContent).toContain(BALANCE_READ_FAILED_COPY);
    rpc.fail = false; await poll();
    expect(document.body.textContent).not.toContain(BALANCE_READ_FAILED_COPY);
    expect(document.body.textContent).not.toMatch(/Couldn't reach Solana/);
  });
});

function Harness() {
  const f = useDevnetFaucet();
  return (
    <div>
      <button data-testid="usdc" onClick={() => void f.airdropUsdc()}>usdc</button>
      <button data-testid="refresh" onClick={() => void f.refreshBalances()}>refresh</button>
      <p data-testid="line">{f.error ?? ""}</p>
    </div>
  );
}

describe("r3 #5: another step's message is not overwritten (DOM)", () => {
  it("a USDC claim line stays on screen when a later balance read fails, and after it recovers", async () => {
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "USDC faucet claim limit reached" }), { status: 500 })) as never;
    render(<Harness />);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    await act(async () => { fireEvent.click(screen.getByTestId("usdc")); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId("line").textContent).toBe("USDC faucet claim limit reached");
    rpc.fail = true;
    await act(async () => { fireEvent.click(screen.getByTestId("refresh")); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId("line").textContent).toBe("USDC faucet claim limit reached");
    rpc.fail = false;
    await act(async () => { fireEvent.click(screen.getByTestId("refresh")); await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId("line").textContent).toBe("USDC faucet claim limit reached");
  });
  it("the read-failed copy does not point at a button that is not there", () => {
    expect(BALANCE_READ_FAILED_COPY).not.toMatch(/press check again/i);
  });
});
