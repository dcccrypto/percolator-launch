// @vitest-environment happy-dom
/**
 * N4 in the real hook with the real SWR: a read that FAILED to load part of the list and gives the same (empty) list as the last good read must still replace the data.
 * SWR keeps the old data when the new data hashes the same, so the flag has to be part of what is hashed (hooks/lean/addons/useMarketLimits.ts `readAll`).
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import React from "react";

const me = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
const flagged = vi.hoisted(() => new WeakSet<object>());
const reads = vi.hoisted(() => ({ n: 0, incompleteAt: -1 }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/views/read")>()),
  readMarketItems: async () => { const a: unknown[] = []; if (reads.n++ === reads.incompleteAt) flagged.add(a); return a; },
  listIncomplete: (a: object | undefined) => !!a && flagged.has(a),
  closedMarketsOf: () => [],
}));
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { listIncomplete } from "@/lib/engine/addons/views/read";

const ctx = {} as never;
const wrapper = ({ children }: { children: React.ReactNode }) => React.createElement(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } }, children);
beforeEach(() => { reads.n = 0; reads.incompleteAt = -1; });
describe("the hook hands the page the flag of the LATEST read", () => {
  it("a good empty read, then a failed-scan empty read: the second replaces the first, the page can tell", async () => {
    reads.incompleteAt = 1;
    const { result } = renderHook(() => useMarketLimits(ctx, me, 600_000), { wrapper });
    await waitFor(() => expect(result.current.items).toBeDefined());
    expect(listIncomplete(result.current.items)).toBe(false);
    await act(async () => { await result.current.refresh(); });
    await waitFor(() => expect(listIncomplete(result.current.items)).toBe(true));
  });
  it("and back: the next good read clears it", async () => {
    reads.incompleteAt = 0;
    const { result } = renderHook(() => useMarketLimits(ctx, me, 600_000), { wrapper });
    await waitFor(() => expect(listIncomplete(result.current.items)).toBe(true));
    await act(async () => { await result.current.refresh(); });
    await waitFor(() => expect(listIncomplete(result.current.items)).toBe(false));
  });
});
