/**
 * RC8.5: the faucet calls from the Fund modal have a client timeout. A hung /api/faucet used to leave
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

describe("faucet client timeout", () => {
  it("USDC: a hung /api/faucet ends with a message and loading false", async () => {
    vi.stubGlobal("fetch", hang());
    const { result } = renderHook(() => useDevnetFaucet());
    let p!: Promise<void>;
    act(() => { p = result.current.airdropUsdc(); });
    expect(result.current.loading).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(FAUCET_CLIENT_TIMEOUT_MS + 100); await p; });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(FAUCET_TIMEOUT_COPY);
  });

  it("SOL: a hung /api/faucet ends with a message, and no second public airdrop is requested", async () => {
    vi.stubGlobal("fetch", hang());
    const { result } = renderHook(() => useDevnetFaucet());
    let p!: Promise<void>;
    act(() => { p = result.current.airdropSol(); });
    await act(async () => { await vi.advanceTimersByTimeAsync(FAUCET_CLIENT_TIMEOUT_MS + 100); await p; });
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(FAUCET_TIMEOUT_COPY);
    expect(h.requestAirdrop).not.toHaveBeenCalled();
  });
});
