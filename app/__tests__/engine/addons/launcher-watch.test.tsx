// @vitest-environment happy-dom
/** The feed the launch form is on is read every few seconds: with only the slow read of all feeds the Launch button stayed off for up to a minute after the price was there. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { act, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";

const s = vi.hoisted(() => ({ time: { A: 100, B: 100 } as Record<string, number | null>, reads: [] as string[], wallet: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: s.wallet }) }));
vi.mock("@/lib/engine/addons/launcher", async (orig) => ({
  ...(await orig<typeof import("@/lib/engine/addons/launcher")>()),
  listLauncherMarkets: async () => [], launcherUnchecked: () => false, launchEnv: async () => ({ cfg: undefined, gate: null }),
  listKnownFeeds: () => [{ symbol: "A", feed: "A" }, { symbol: "B", feed: "B" }],
  readFeedState: async (_: unknown, feed: string) => { s.reads.push(feed); const t = s.time[feed]!; return t === null ? { price: null, publishTime: null } : { price: BigInt(t), publishTime: t }; },
}));
import { useLauncher, WATCH_POLL_MS } from "@/hooks/lean/addons/useLauncher";

const ctx = { dep: { launcher: { cfg: Keypair.generate().publicKey } } } as never;
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = () => renderHook(() => useLauncher(ctx, null), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig> });
beforeEach(() => { vi.useFakeTimers(); s.time = { A: 100, B: 100 }; s.reads = []; s.wallet = Keypair.generate().publicKey; });
afterEach(() => { vi.useRealTimers(); });

describe("the watched feed", () => {
  it("a new price shows within one short poll, and the other feeds are not read more often", async () => {
    const h = mount();
    await pass(100);
    act(() => h.result.current.watchFeed("A"));
    await pass(100);
    s.time = { A: 160, B: 160 }; s.reads = [];
    await pass(WATCH_POLL_MS);
    expect(h.result.current.publishTimes).toEqual({ A: 160, B: 100 });
    expect(h.result.current.marks!.A).toBe(160n);
    expect(new Set(s.reads)).toEqual(new Set(["A"]));
  });
  it("a visitor without a wallet reads it once: an idle page sends nothing", async () => {
    s.wallet = null;
    const h = mount();
    await pass(100);
    act(() => h.result.current.watchFeed("A"));
    await pass(100);
    expect(s.reads).toContain("A"); s.reads = [];
    await pass(180_000); expect(s.reads).toEqual([]);
  });
  it("the visitor's copy says when it was read, and connecting a wallet reads every feed again at once", async () => {
    s.wallet = null;
    const h = mount();
    await pass(100);
    const at = h.result.current.readAt!;
    expect(Math.abs(at - Math.floor(Date.now() / 1000))).toBeLessThanOrEqual(1);
    await pass(900_000); expect(h.result.current.readAt).toBe(at);
    s.reads = []; s.time = { A: 900, B: 900 }; s.wallet = Keypair.generate().publicKey;
    h.rerender(); await pass(100);
    expect(new Set(s.reads)).toEqual(new Set(["A", "B"]));
    expect(h.result.current.publishTimes).toEqual({ A: 900, B: 900 });
    expect(h.result.current.readAt!).toBeGreaterThan(at);
  });
  it("an answer that is older or empty never replaces a newer one, and nothing is watched any more after null", async () => {
    const h = mount();
    await pass(100);
    act(() => h.result.current.watchFeed("A"));
    s.time.A = 50; await pass(WATCH_POLL_MS + 100);
    expect(h.result.current.publishTimes!.A).toBe(100);
    s.time.A = null; await pass(WATCH_POLL_MS);
    expect(h.result.current.marks!.A).toBe(100n);
    act(() => h.result.current.watchFeed(null));
    await pass(100); s.reads = [];
    await pass(WATCH_POLL_MS * 3);
    expect(s.reads).toEqual([]);
  });
});
