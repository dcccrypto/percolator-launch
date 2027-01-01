// @vitest-environment happy-dom
/** #4255: the money went into a market that had just ended. The toast of the press must not say that no money moved. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, waitFor } from "@testing-library/react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({ wallet: { publicKey: null as PublicKey | null, signTransaction: async (t: unknown) => t }, says: "" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), readMarketItems: async () => [], visibleItems: (x: unknown) => x, listIncomplete: () => false, feedUnchecked: () => false, closedMarketsOf: () => [], uncheckedKey: () => "" }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), openTradingFlow: async () => { throw new Error(h.says); } }));
import { Toaster } from "@/components/lean/kit/toast";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { ENDED_FILLED, MARKET_ENDED_SIGNED } from "@/lib/engine/addons/views/enable";

const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const k = () => Keypair.generate().publicKey;
afterEach(() => cleanup());
describe("the toast of an opening whose market has ended", () => {
  it.each([[ENDED_FILLED, false, /Money moved/, /No money moved/], [ENDED_FILLED, true, /Money moved/, /No money moved/], [MARKET_ENDED_SIGNED, false, /No money moved/, /Money moved\. Look/], ["This market ended while you were adding to it. Your USDC is in its vault. Press Manage on it under My markets to see what you can take out.", true, /Money moved/, /No money moved/]] as const)("%s (refill: %s)", async (says, refill, yes, no) => {
    const me = k(); h.wallet = { publicKey: me, signTransaction: async (t) => t }; h.says = says; render(<Toaster />);
    const { result } = renderHook(() => useMarketLimits({ conn: {}, lean: {}, dep: {} } as never, me), { wrapper: wrap });
    await act(async () => { await result.current.enableTrading({ market: k(), creator: me, lpAmount: 1n, spreadBps: 100n, refill } as never).catch(() => {}); });
    const said = () => { const t = document.body.textContent!; return t.slice(t.lastIndexOf(refill ? "Add to your vault" : "Finish opening")); }; // the newest one: those of the rows before still stand there
    await waitFor(() => expect(said()).toContain(says)); expect(said()).toMatch(yes); expect(said()).not.toMatch(no);
  });
});
