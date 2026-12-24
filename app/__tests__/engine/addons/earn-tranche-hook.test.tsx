// @vitest-environment happy-dom
/** The Earn hook: an ordinary collect never gives anything up; only "Take ... now" does. */
import { it, expect, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const wallet = Keypair.generate().publicKey;
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: wallet, signTransaction: async () => {} }), useConnectionCompat: () => ({ connection: null }) }));
const collect = vi.fn(async (..._: unknown[]) => ({ signature: "S" }));
vi.mock("@/lib/engine/addons/earn/tranche-flows", async (original) => ({ ...(await original<object>()), earnCollectFlow: (...a: unknown[]) => collect(...a) }));
vi.mock("@/lib/engine/addons/earn/tranche", async (original) => ({ ...(await original<object>()), readTranches: async () => [] }));

import { useEarnTranches } from "@/hooks/lean/addons/useEarnTranches";

it("collect sends no consent to take less, takeLess does; a refusal is shown", async () => {
  const row = {} as never, view = {} as never, { result } = renderHook(() => useEarnTranches({} as never, wallet));
  await act(async () => { await result.current.collect(view, row); }); await act(async () => { await result.current.takeLess(view, row); });
  expect(collect.mock.calls.map((c) => c[3])).toEqual([undefined, { takeLess: true }]);
  collect.mockRejectedValueOnce(new Error("Not now.")); await act(async () => { await result.current.collect(view, row); });
  expect(result.current.actionError).toBe("Not now.");
});
