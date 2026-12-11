/**
 * RC9 (council r2 #7 + #3): the fallback SOL airdrop timeout keeps its copy; a 202 USDC pending is not 'done'. Earlier: the faucet calls from the Fund modal have a client timeout. A hung /api/faucet used to leave
 * "Airdropping SOL…" / the USDC step spinning with no message.
 */
import { act, renderHook } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const WALLET = new PublicKey("9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM");
const h = vi.hoisted(() => ({ requestAirdrop: vi.fn() }));
vi.mock("@solana/web3.js", async (orig) => {
  const actual = await orig<typeof import("@solana/web3.js")>();
  class FakeConnection { requestAirdrop = h.requestAirdrop; getSignatureStatuses = vi.fn(async () => ({ value: [null] })); }
  return { ...actual, Connection: FakeConnection };
});
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: WALLET, connected: true }),
  useConnectionCompat: () => ({
    connection: { getBalance: vi.fn().mockResolvedValue(0), getTokenAccountBalance: vi.fn().mockRejectedValue(new Error("could not find account")) },
  }),
}));
vi.mock("@/hooks/usePortfolio", async () => await import("./helpers/portfolio-mock"));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ testUsdcMint: "DvH13uxzTzo1xVFwkbJ6YASkZWs6bm3vFDH4xu7kUYTs" }) }));
import { FAUCET_CLIENT_TIMEOUT_MS, FAUCET_TIMEOUT_COPY, useDevnetFaucet } from "@/hooks/useDevnetFaucet";

const hang = () => vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_res, rej) => {
  init?.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
}));

beforeEach(() => {
  vi.useFakeTimers();
  h.requestAirdrop.mockReset().mockRejectedValue(new Error("429"));
  const store: Record<string, string> = {};
  vi.stubGlobal("localStorage", { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; }, removeItem: (k: string) => { delete store[k]; } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("faucet client, r2", () => {
  it("SOL fallback airdrop that hangs ends with the timeout copy, not the generic 'couldn't get devnet SOL'", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "nope" }), { status: 500 })));
    h.requestAirdrop.mockReset().mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useDevnetFaucet());
    let p!: Promise<void>;
    act(() => { p = result.current.airdropSol(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(FAUCET_CLIENT_TIMEOUT_MS + 100); await p; });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(FAUCET_TIMEOUT_COPY);
  });

  it("USDC answered 202 pending: error shown, step not marked done", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ funded: false, pending: true, error: "Your test USDC was sent but is not confirmed yet. Check your balance in a minute before trying again." }), { status: 202 })));
    const { result } = renderHook(() => useDevnetFaucet());
    await act(async () => { await result.current.airdropUsdc(); });
    expect(result.current.error).toMatch(/sent but is not confirmed yet/);
    expect(result.current.usdcDone).toBe(false);
  });
});

describe("RC17-2: check-again says the mint failed on chain", () => {
  it("RC19: released:true -> says nothing arrived and the user can claim again (not 'check your balance in a minute')", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string) => u.includes("signature=")
      ? new Response(JSON.stringify({ status: "failed", released: true }), { status: 200 })
      : new Response(JSON.stringify({ funded: false, pending: true, signature: "sig1", error: "Your test USDC was sent but is not confirmed yet. Check your balance in a minute before trying again." }), { status: 202 })));
    const { result } = renderHook(() => useDevnetFaucet());
    let p!: Promise<void>;
    act(() => { p = result.current.airdropUsdc(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); await p; });
    expect(result.current.error).toBe("The mint failed on chain; nothing arrived. You can claim again now.");
    expect(result.current.usdcDone).toBe(false);
  });

  it("released:false -> never claim-again-now, never points USDC at the SOL faucet", async () => {
    vi.stubGlobal("fetch", vi.fn(async (u: string) => u.includes("signature=")
      ? new Response(JSON.stringify({ status: "failed", released: false }), { status: 200 })
      : new Response(JSON.stringify({ funded: false, pending: true, signature: "sig1", error: "Your test USDC was sent but is not confirmed yet. Check your balance in a minute before trying again." }), { status: 202 })));
    const { result } = renderHook(() => useDevnetFaucet());
    let p!: Promise<void>;
    act(() => { p = result.current.airdropUsdc(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6_000); await p; });
    expect(result.current.error).toBe("The mint failed on chain; nothing arrived. We couldn't confirm your daily claim was freed: try claiming again, and if it's refused, try again tomorrow.");
    expect(result.current.error).not.toMatch(/faucet\.solana\.com/);
    expect(result.current.usdcDone).toBe(false);
  });
});
