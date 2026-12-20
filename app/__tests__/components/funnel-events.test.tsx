/**
 * O-KPI-VIEWS funnel wiring: the hooks/components emit through track(), and the wizard, the order ticket and the
 * providers actually use them (same source-scan technique as create-market-cancel-on-unmount.test.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, renderHook } from "@testing-library/react";
import { SystemProgram } from "@solana/web3.js";
import path from "path";
import { readSource } from "../helpers/source-scan";

const { track, wallet } = vi.hoisted(() => ({
  track: vi.fn(),
  wallet: { current: { connected: false, publicKey: null as unknown } },
}));
vi.mock("@/lib/analytics", () => ({ track }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => wallet.current }));

import { FunnelWalletTracker } from "@/components/analytics/FunnelWalletTracker";
import { useMarketCreatedEvent, useWizardStartedEvent } from "@/hooks/useFunnelEvents";

beforeEach(() => {
  track.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  wallet.current = { connected: false, publicKey: null };
});

describe("FunnelWalletTracker", () => {
  it("sends wallet_connected once a wallet is connected, and nothing while disconnected", () => {
    const { rerender } = render(<FunnelWalletTracker />);
    expect(track).not.toHaveBeenCalled();
    wallet.current = { connected: true, publicKey: SystemProgram.programId };
    rerender(<FunnelWalletTracker />);
    rerender(<FunnelWalletTracker />);
    expect(track.mock.calls).toEqual([["wallet_connected", { returning: false }]]);
  });
});

describe("useMarketCreatedEvent / useWizardStartedEvent", () => {
  it("market_created fires only when the launch has succeeded, once per market", () => {
    const { rerender } = renderHook((p: { slab: string | null; ok: boolean }) => useMarketCreatedEvent(p.slab, p.ok), { initialProps: { slab: "S1", ok: false } });
    expect(track).not.toHaveBeenCalled();
    rerender({ slab: "S1", ok: true });
    rerender({ slab: "S1", ok: true });
    expect(track.mock.calls).toEqual([["market_created", { market: "S1" }]]);
  });
  it("market_created does not fire without a slab address", () => {
    renderHook(() => useMarketCreatedEvent(null, true));
    expect(track).not.toHaveBeenCalled();
  });
  it("wizard_started fires on mount with the resume flag", () => {
    renderHook(() => useWizardStartedEvent(true));
    expect(track.mock.calls).toEqual([["wizard_started", { resumed: true }]]);
  });
});

const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const src = (rel: string) => code(readSource(path.resolve(__dirname, "../..", rel)));

describe("wiring", () => {
  it("the wizard sends wizard_started and market_created (from the same success condition that shows LaunchSuccess)", () => {
    const w = src("components/create/CreateMarketWizard.tsx");
    expect(w).toMatch(/useWizardStartedEvent\(!!resumeSlabParam\)/);
    expect(w).toMatch(/const isSuccess = [^;]+;\s*useMarketCreatedEvent\(createState\.slabAddress, isSuccess\);/);
  });
  it("the order ticket sends the first fill after the zero-fill early return, before the result is worded", () => {
    const o = src("components/trade/OrderTicket.tsx");
    const zero = o.indexOf('limitsFillResult?.kind === "zero"');
    const fire = o.indexOf("trackFirstFill({");
    const sent = o.indexOf('setResult({ kind: "sent"', fire);
    expect(zero).toBeGreaterThan(-1);
    expect(fire).toBeGreaterThan(zero);
    expect(sent).toBeGreaterThan(fire);
    expect(o.slice(zero, fire)).toMatch(/return;/); // the zero branch has returned before we get to the funnel call
    expect(o.match(/trackFirstFill\(/g)).toHaveLength(1);
  });
  it("the wallet tracker is mounted inside the wallet provider", () => {
    const p = src("app/providers.tsx");
    expect(p.indexOf("<FunnelWalletTracker />")).toBeGreaterThan(p.indexOf("<WalletProvider>"));
    expect(p.indexOf("<FunnelWalletTracker />")).toBeLessThan(p.indexOf("</WalletProvider>"));
  });
  it("the new event names are stable constants", async () => {
    const { ANALYTICS_EVENTS } = await import("@/lib/analytics-config");
    expect(ANALYTICS_EVENTS).toMatchObject({ WIZARD_STARTED: "wizard_started", FIRST_FILL: "first_fill", CONNECT_TO_FIRST_TRADE: "connect_to_first_trade", MARKET_CREATED: "market_created", WALLET_CONNECTED: "wallet_connected" });
  });
});
