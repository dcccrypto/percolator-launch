// @vitest-environment happy-dom
/** The Earn hook remembers which withdrawal the liquidity vault could only pay in part, so the panel can offer to collect that part. */
import { describe, it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const wallet = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: wallet, signTransaction: async () => {} }), useConnectionCompat: () => ({ connection: null }) }));
const collect = vi.fn();
vi.mock("@/lib/engine/addons/earn/tranche-flows", async (original) => ({ ...(await original<object>()), earnCollectFlow: (...a: unknown[]) => collect(...a) }));
vi.mock("@/lib/engine/addons/earn/tranche", async (original) => ({ ...(await original<object>()), readTranches: async () => [] }));

import { useEarnTranches } from "@/hooks/lean/addons/useEarnTranches";
import { EarnPartOnly, PART_ONLY } from "@/lib/engine/addons/earn/tranche-flows";

describe("useEarnTranches: partial collect", () => {
  it("a part-only refusal is kept for that ticket and shown in plain words; the part button asks for the part", async () => {
    const ticket = Keypair.generate().publicKey, row = { address: ticket } as never, view = {} as never;
    const { result } = renderHook(() => useEarnTranches({} as never, wallet));
    collect.mockRejectedValueOnce(new EarnPartOnly(ticket, PART_ONLY));
    await act(async () => { await result.current.collect(view, row); });
    expect([...result.current.partOnly!]).toEqual([ticket.toBase58()]);
    expect(result.current.actionError).toBe(PART_ONLY);
    collect.mockResolvedValueOnce({ signature: "S" });
    await act(async () => { await result.current.collectPart(view, row); });
    expect(collect.mock.calls.map((c) => c[3])).toEqual([{}, { part: true }]);
  });
});
