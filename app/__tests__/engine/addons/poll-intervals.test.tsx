// @vitest-environment happy-dom
/** The /lean page's pollers share one slow interval: the marks read about every 10 s, the rest at most ~3 times in 60 s (before: every 4-5 s = 13-15 times), and none polls while the tab is hidden. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, cleanup } from "@testing-library/react";
import { SWRConfig } from "swr";
import React from "react";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/launcher", async (orig) => ({ ...(await orig<object>()), listLauncherMarkets: async () => { calls.launcher++; return []; }, listKnownFeeds: () => [], launchEnv: async () => ({ cfg: null, gate: null }), readFeedPriceE6: async () => null }));
import { useLeanData } from "@/hooks/lean/useLeanEngine";
import { LEAN_POLL_MS } from "@/lib/engine/poll";
import { Keypair } from "@solana/web3.js";

const OWNER = Keypair.generate().publicKey;
const calls = { markets: 0, account: 0, vault: 0, bal: 0, launcher: 0 };
const adapter = { getMarkets: async () => { calls.markets++; return []; }, findAccount: async () => { calls.account++; return null; }, getVault: async () => { calls.vault++; return null; }, quoteTokenAccount: async () => OWNER } as never;
const connection = { getTokenAccountBalance: async () => { calls.bal++; return { value: { amount: "0" } }; } } as never;
const swr = ({ children }: { children: React.ReactNode }) => React.createElement(SWRConfig, { value: { provider: () => new Map(), dedupingInterval: 0 } }, children);
const total = () => calls.markets + calls.account + calls.vault + calls.bal;
const setHidden = (h: boolean) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") }); document.dispatchEvent(new Event("visibilitychange")); };
beforeEach(() => { vi.useFakeTimers(); Object.keys(calls).forEach((k) => ((calls as Record<string, number>)[k] = 0)); setHidden(false); });
afterEach(() => { cleanup(); vi.useRealTimers(); setHidden(false); });

describe("poll intervals", () => {
  it("the shared interval is at least 15 s", () => expect(LEAN_POLL_MS).toBeGreaterThanOrEqual(15_000));
  it("useLeanData in a 60 s window: marks and position about every 10 s (<= 7 reads), balance <= 3, vault <= 2", async () => {
    renderHook(() => useLeanData(adapter, connection, OWNER), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.markets).toBeGreaterThanOrEqual(5); expect(calls.account).toBeGreaterThanOrEqual(5); // the user's own market stays fresh (<= 10 s)
    expect(Math.max(calls.markets, calls.account)).toBeLessThanOrEqual(7);
    expect(calls.bal).toBeLessThanOrEqual(3);
    expect(calls.vault).toBeLessThanOrEqual(2);
  });
  it("useLeanData for a visitor without a wallet reads the market list about every 30 s (<= 3 reads a minute)", async () => {
    renderHook(() => useLeanData(adapter, connection, null), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls.markets).toBeLessThanOrEqual(3); expect(calls.markets).toBeGreaterThanOrEqual(1);
    expect(calls.account).toBe(0);
  });
  it("connecting a wallet reads the market list at once (not after the visitor's 30 s interval)", async () => {
    const { rerender } = renderHook(({ o }: { o: typeof OWNER | null }) => useLeanData(adapter, connection, o), { wrapper: swr, initialProps: { o: null as typeof OWNER | null } });
    await vi.advanceTimersByTimeAsync(5_000);
    const before = calls.markets;
    rerender({ o: OWNER });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls.markets).toBeGreaterThan(before);
  });
  it("useLeanData does not poll while the tab is hidden", async () => {
    renderHook(() => useLeanData(adapter, connection, OWNER), { wrapper: swr });
    await vi.advanceTimersByTimeAsync(1_000);
    setHidden(true); const t = total();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(total() - t).toBe(0);
  });
});
