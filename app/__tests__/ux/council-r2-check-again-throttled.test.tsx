/**
* Adopted from the operator PoC (council ux1209-4038-r2): the r2 Fund-modal primary "I've added SOL: check again" calls
 * refreshBalances(). When the RPC is throttled/exhausted (what measure-r2/after-r2 hit), getBalance rejects and
 * refreshBalances swallows it: the click changes nothing the user can see (no busy state, no "couldn't check").
 * Expected (goal: every step fails with a plain-language recovery): some visible state after a failed re-check.
 */
import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

const pk = new PublicKey("3BeCeBqeXQspyANAwp946eDisWtgP6LRZP1dUHqZa8AW");
const conn = {
  getBalance: vi.fn(async () => { throw new Error("429 Too Many Requests: max usage reached"); }),
  getTokenAccountBalance: vi.fn(async () => { throw new Error("429 Too Many Requests: max usage reached"); }),
};
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: pk, connected: true }),
  useConnectionCompat: () => ({ connection: conn }),
}));
vi.mock("@/hooks/usePortfolio", () => ({
  usePortfolio: () => ({ positions: [], loading: false, error: null }),
  isOpenPosition: () => false,
}));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ testUsdcMint: "So11111111111111111111111111111111111111112" }) }));

import { useDevnetFaucet } from "@/hooks/useDevnetFaucet";

describe("operator r2: 'check again' under an exhausted RPC", () => {
  it("a failed re-check leaves a visible trace (error / status), not a silent no-op", async () => {
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    const { result } = renderHook(() => useDevnetFaucet());
    const before = { error: result.current.error, sol: result.current.solBalance, loading: result.current.loading };
    await act(async () => { await result.current.refreshBalances(); });
    const after = { error: result.current.error, sol: result.current.solBalance, loading: result.current.loading };
    // Silent no-op = identical state, and the modal could never even open (solBalance stays null -> wantsFunding false).
    expect(after).not.toEqual(before);
  });
  it("a fresh wallet whose balance read fails still gets the Fund modal (or a network line)", async () => {
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    const { result } = renderHook(() => useDevnetFaucet());
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(result.current.shouldShow || /network|reach|connect/i.test(result.current.error ?? "")).toBe(true);
  });
});
