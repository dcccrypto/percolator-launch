// @vitest-environment happy-dom
/** "Close what is left": what stands in the wallet step, before the signature. */
import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ said: [] as string[], wallet: { publicKey: null as unknown, signTransaction: async (t: unknown) => t } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (_: unknown, step: string) => { m.said.push(step); return { signature: "s" }; } }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), readMarketItems: async () => [], visibleItems: (x: unknown) => x, listIncomplete: () => false, feedUnchecked: () => false, closedMarketsOf: () => [], uncheckedKey: () => "" }));

import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

afterEach(cleanup);

it("the wallet step says what the close can take from one at or near liquidation", async () => {
  const me = Keypair.generate().publicKey; m.wallet = { publicKey: me as PublicKey, signTransaction: async (t: unknown) => t };
  const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
  const { result } = renderHook(() => useMarketLimits({ conn: {}, lean: {}, dep: {} } as never, me), { wrapper: wrap });
  await act(async () => { await result.current.closeLeft(Keypair.generate().publicKey); });
  expect(m.said).toHaveLength(1);
  expect(m.said[0]).toContain("If yours is at or near liquidation, you can lose all that is left of it.");
  expect(m.said[0]).toContain("A position over the margin line closes at up to 1 % worse than the market's price (up to 10 % if the vault is at its stop).");
  expect(m.said[0]).not.toMatch(/closed at the market's price/);
});
