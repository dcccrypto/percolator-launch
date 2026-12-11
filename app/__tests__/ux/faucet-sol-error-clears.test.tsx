/**
 * Council ux1209-4038 r2 F: the SOL step's failure line ("…faucet is closed… faucet.solana.com…") must clear once SOL
 * arrives from elsewhere (the next balance read sees it); it used to stay up over a funded wallet.
 */
import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

const pk = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const bal = { lamports: 0 };
const conn = {
  getBalance: vi.fn(async () => bal.lamports),
  getTokenAccountBalance: vi.fn(async () => ({ value: { amount: "10000000000" } })),
};
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: pk, connected: true }), useConnectionCompat: () => ({ connection: conn }) }));
vi.mock("@/hooks/usePortfolio", () => ({ usePortfolio: () => ({ positions: [], loading: false, error: null }), isOpenPosition: () => false }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ testUsdcMint: "So11111111111111111111111111111111111111112" }) }));
vi.mock("@solana/web3.js", async (orig) => {
  const real = await orig<typeof import("@solana/web3.js")>();
  class ClosedFaucetConnection { async requestAirdrop(): Promise<string> { throw new Error('410 : {"jsonrpc":"2.0","error":{"code": 410, "message":"The RPC faucet is closed on this cluster."}}'); } }
  return { ...real, Connection: ClosedFaucetConnection };
});

import { useDevnetFaucet } from "@/hooks/useDevnetFaucet";

describe("SOL failure line clears when SOL lands", () => {
  it("closed faucet -> plain line; SOL arrives -> the line is gone", async () => {
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ error: "budget spent" }), { status: 429 })) as never;
    const { result } = renderHook(() => useDevnetFaucet());
    await act(async () => { await result.current.airdropSol(); });
    expect(result.current.error).toMatch(/faucet is closed/i);
    bal.lamports = 1_000_000_000;
    await act(async () => { await result.current.refreshBalances(); });
    expect(result.current.error).toBeNull();
  });
});
