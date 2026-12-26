// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";

const k = () => Keypair.generate().publicKey.toBase58();

describe("F12: useLeanFaucet rapid double-click sends 2 POSTs & wallet switch leaks Wallet A's message onto Wallet B", () => {
  afterEach(() => cleanup());

  it("control: single click on one wallet sends 1 POST and shows message for that wallet", async () => {
    const orig = process.env.NEXT_PUBLIC_LEAN_CLUSTER;
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    try {
      const fetcher = vi.fn(async (_u: any, init?: any) => ({ ok: true, json: async () => (init?.method ? { solLamports: "50000000" } : { enabled: true }) }));
      const w = k(), mint = k(), { result } = renderHook(() => useLeanFaucet(w, mint, fetcher as any));
      await waitFor(() => expect(result.current.enabled).toBe(true));
      await act(async () => { await result.current.claim(); });
      expect(fetcher.mock.calls.filter((c) => c[1]?.method === "POST")).toHaveLength(1);
      expect(result.current.msg).toContain("Test USDC sent");
    } finally { if (orig === undefined) delete process.env.NEXT_PUBLIC_LEAN_CLUSTER; else process.env.NEXT_PUBLIC_LEAN_CLUSTER = orig; }
  });

  it("repro: rapid double-click fires 2 concurrent POSTs and wallet switch displays Wallet A's grant message on Wallet B", async () => {
    const orig = process.env.NEXT_PUBLIC_LEAN_CLUSTER;
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    try {
      const resolvers: ((v: any) => void)[] = [];
      const fetcher = vi.fn(async (_u: any, init?: any) => {
        if (!init?.method) return { ok: true, json: async () => ({ enabled: true }) };
        return new Promise((r) => resolvers.push(r));
      });
      const wA = k(), wB = k(), mint = k();
      const { result, rerender } = renderHook(({ w }) => useLeanFaucet(w, mint, fetcher as any), { initialProps: { w: wA } });
      await waitFor(() => expect(result.current.enabled).toBe(true));

      act(() => { void result.current.claim(); void result.current.claim(); });
      const posts = fetcher.mock.calls.filter((c) => c[1]?.method === "POST").length;

      rerender({ w: wB });
      await act(async () => { resolvers.forEach((r) => r({ ok: true, json: async () => ({ solLamports: "50000000" }) })); });

      expect(posts).toBe(1);
      expect(result.current.msg).toBeNull();
    } finally { if (orig === undefined) delete process.env.NEXT_PUBLIC_LEAN_CLUSTER; else process.env.NEXT_PUBLIC_LEAN_CLUSTER = orig; }
  });
});
