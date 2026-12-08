/**
 * v22dev item 18: the faucet treated 0.05 SOL as "enough", but the v2.2 first trade moves ~0.0545 SOL into the new
 * portfolio account's rent (plus fees). A wallet holding 0.05-0.06 SOL was never prompted and still could not open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { LAMPORTS_PER_SOL, PublicKey } from "@solana/web3.js";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { firstTradeMinSolLamports, FIRST_TRADE_SOL_BUFFER } from "@/lib/first-trade-sol";
import { rentSol } from "@/lib/rent";
import { portfolioAccountLen } from "@/lib/v22/layout";
import { useDevnetFaucet } from "@/hooks/useDevnetFaucet";

const WALLET = new PublicKey("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
const rpc = vi.hoisted(() => ({ lamports: 0, usdcAtoms: "5000000000", wallet: null as unknown }));

vi.mock("@/hooks/useWalletCompat", () => {
  const connection = {
    getBalance: async () => rpc.lamports,
    getTokenAccountBalance: async () => ({ value: { amount: rpc.usdcAtoms } }),
  };
  return {
    useWalletCompat: () => ({ publicKey: rpc.wallet, connected: true }),
    useConnectionCompat: () => ({ connection }),
  };
});
vi.mock("@solana/spl-token", async (orig) => ({
  ...(await orig<typeof import("@solana/spl-token")>()),
  getAssociatedTokenAddressSync: (_mint: unknown, owner: unknown) => owner,
}));
vi.mock("@/hooks/usePortfolio", async () => await import("./helpers/portfolio-mock"));
vi.mock("@/lib/config", () => ({
  getConfig: () => ({ testUsdcMint: "DvH13uxzTzo1xVFwkbJ6YASkZWs6bm3vFDH4xu7kUYTs" }),
}));

const env = process.env;
beforeEach(() => {
  __setDevnetV22ForTest(true);
  rpc.wallet = WALLET;
  process.env = { ...env, NEXT_PUBLIC_SOLANA_NETWORK: "devnet" };
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => {
  __setDevnetV22ForTest(null);
  process.env = env;
  vi.unstubAllGlobals();
});

describe("faucet SOL threshold covers the first trade", () => {
  it("the minimum is the v2.2 portfolio rent plus the buffer, above 0.05 SOL", () => {
    const rent = rentSol(portfolioAccountLen());
    expect(rent).toBeGreaterThan(0.05); // the old flat threshold was below the rent alone
    expect(firstTradeMinSolLamports()).toBe(Math.ceil((rent + FIRST_TRADE_SOL_BUFFER) * LAMPORTS_PER_SOL));
  });

  it("a wallet at 0.055 SOL (old 'enough') is NOT done: SOL step still offered", async () => {
    rpc.lamports = 55_000_000;
    const { result } = renderHook(() => useDevnetFaucet());
    await act(async () => { await result.current.refreshBalances(); });
    expect(result.current.solBalance).toBeCloseTo(0.055);
    expect(result.current.solDone).toBe(false);
  });

  it("NEGATIVE CONTROL: a wallet at the minimum is done", async () => {
    rpc.lamports = firstTradeMinSolLamports();
    const { result } = renderHook(() => useDevnetFaucet());
    await act(async () => { await result.current.refreshBalances(); });
    expect(result.current.solDone).toBe(true);
  });
});
