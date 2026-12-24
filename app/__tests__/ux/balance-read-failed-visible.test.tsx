/**
 * Council ux1209-4038 r3 #1/#5: a fresh wallet on a throttled / exhausted RPC saw nothing (no Fund modal, no network
 * line). A failed balance read now raises the page-wide "Reconnecting to Solana…" bar (asserted in the DOM), and the
 * plain line never replaces another step's message.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, renderHook, screen } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { ConnectionBar } from "@/components/layout/ConnectionBar";
import { __resetRpcHealthForTest } from "@/lib/rpc-health";

const pk = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const rpc = { fail: true };
const conn = {
  getBalance: vi.fn(async () => { if (rpc.fail) throw new Error("429 Too Many Requests: max usage reached"); return 1_000_000_000; }),
  getTokenAccountBalance: vi.fn(async () => { if (rpc.fail) throw new Error("429 Too Many Requests"); return { value: { amount: "0" } }; }),
};
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: pk, connected: true }), useConnectionCompat: () => ({ connection: conn }) }));
vi.mock("@/hooks/usePortfolio", () => ({ usePortfolio: () => ({ positions: [], loading: false, error: null }), isOpenPosition: () => false }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ testUsdcMint: "So11111111111111111111111111111111111111112" }) }));

import { useDevnetFaucet, BALANCE_READ_FAILED_COPY } from "@/hooks/useDevnetFaucet";

describe("balance read failure is visible", () => {
  beforeEach(() => { __resetRpcHealthForTest(); rpc.fail = true; process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet"; });

  it("raises the Reconnecting bar in the DOM, and a good read clears the plain line", async () => {
    render(<ConnectionBar />);
    expect(screen.queryByTestId("connection-bar")).toBeNull();
    const { result } = renderHook(() => useDevnetFaucet());
    await act(async () => { await result.current.refreshBalances(); });
    expect(screen.getByTestId("connection-bar").textContent).toMatch(/Reconnecting to Solana/);
    expect(result.current.error).toBe(BALANCE_READ_FAILED_COPY);
    expect(BALANCE_READ_FAILED_COPY).not.toMatch(/press check again/);
    rpc.fail = false;
    await act(async () => { await result.current.refreshBalances(); });
    expect(result.current.error).toBeNull();
  });
});
