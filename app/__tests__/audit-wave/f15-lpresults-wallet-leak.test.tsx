// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const mocks = vi.hoisted(() => ({
  wallet: { publicKey: null as PublicKey | null, signTransaction: async (t: any) => t },
  withdrawPress: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mocks.wallet }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({
  ...(await o<object>()),
  readMarketItems: async () => [],
  visibleItems: (x: any) => x,
  listIncomplete: () => false,
  feedUnchecked: () => false,
  closedMarketsOf: () => [],
  uncheckedKey: () => "",
}));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (o) => ({
  ...(await o<object>()),
  withdrawPress: (...a: unknown[]) => mocks.withdrawPress(...a),
}));

import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

const k = () => Keypair.generate().publicKey;
const U = 1_000_000n;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

describe("F15: useMarketLimits lpResults has no wallet scoping -> leaks Wallet A's LP withdrawal result onto Wallet B", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  it("control: on Wallet A, lpWithdraw records Wallet A's withdrawal result in lpResults", async () => {
    const wA = k(), cfg = k(), mkt = k();
    mocks.wallet = { publicKey: wA, signTransaction: async (t: any) => t };
    mocks.withdrawPress.mockResolvedValueOnce({ kind: "sent", signature: "sigA", amount: 500n * U, cfgAddress: cfg, market: mkt, at: Date.now() });
    const ctx = { conn: {}, lean: {}, dep: {} } as any;
    const { result } = renderHook(({ owner }) => useMarketLimits(ctx, owner), { initialProps: { owner: wA }, wrapper: wrap });
    await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfg, amount: 500n * U }); });
    expect(result.current.lpResults).toHaveLength(1);
    expect(result.current.lpResults[0]!.outcome.kind).toBe("sent");
  });

  it("repro: switching from Wallet A to Wallet B keeps Wallet A's LP withdrawal result visible on Wallet B's /my-markets", async () => {
    const wA = k(), wB = k(), cfg = k(), mkt = k();
    mocks.wallet = { publicKey: wA, signTransaction: async (t: any) => t };
    mocks.withdrawPress.mockResolvedValueOnce({ kind: "sent", signature: "sigA", amount: 500n * U, cfgAddress: cfg, market: mkt, at: Date.now() });
    const ctx = { conn: {}, lean: {}, dep: {} } as any;
    const { result, rerender } = renderHook(({ owner }) => useMarketLimits(ctx, owner), { initialProps: { owner: wA }, wrapper: wrap });
    await act(async () => { await result.current.lpWithdraw({ cfgAddress: cfg, amount: 500n * U }); });
    expect(result.current.lpResults).toHaveLength(1);

    // Switch to Wallet B!
    mocks.wallet = { publicKey: wB, signTransaction: async (t: any) => t };
    rerender({ owner: wB });
    await waitFor(() => expect(mocks.wallet.publicKey?.equals(wB)).toBe(true));

    // Expected: Wallet B must NOT see Wallet A's withdrawal confirmation/amount/refusal in lpResults!
    expect(result.current.lpResults).toHaveLength(0);
  });
});
