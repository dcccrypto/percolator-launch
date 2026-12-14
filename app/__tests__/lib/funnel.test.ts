/**
 * Launch-funnel events (O-KPI-VIEWS, lib/funnel.ts): what is sent through track(), and when it is NOT sent again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { track } = vi.hoisted(() => ({ track: vi.fn() }));
vi.mock("@/lib/analytics", () => ({ track }));

import { FUNNEL_STORAGE_KEY, trackFirstFill, trackMarketCreated, trackWalletConnected, trackWizardStarted } from "@/lib/funnel";

const W = "Wallet1111111111111111111111111111111111111";
const M = "Market111111111111111111111111111111111111";

beforeEach(() => {
  track.mockClear();
  localStorage.clear();
  sessionStorage.clear();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T10:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("wizard_started", () => {
  it("is sent once per tab session, with whether the launch is a resume", () => {
    trackWizardStarted({ resumed: false });
    trackWizardStarted({ resumed: false });
    expect(track.mock.calls).toEqual([["wizard_started", { resumed: false }]]);
    sessionStorage.clear(); // a new tab session
    trackWizardStarted({ resumed: true });
    expect(track).toHaveBeenLastCalledWith("wizard_started", { resumed: true });
    expect(track).toHaveBeenCalledTimes(2);
  });
});

describe("market_created", () => {
  it("is sent once per market, so reopening the success screen does not count it twice", () => {
    trackMarketCreated(M);
    trackMarketCreated(M);
    trackMarketCreated("Other");
    expect(track.mock.calls).toEqual([["market_created", { market: M }], ["market_created", { market: "Other" }]]);
  });
  it("sends nothing without a market address", () => {
    trackMarketCreated("");
    expect(track).not.toHaveBeenCalled();
  });
});

describe("wallet_connected", () => {
  it("is sent once per wallet per tab session; a later session marks it returning", () => {
    trackWalletConnected(W);
    trackWalletConnected(W);
    expect(track.mock.calls).toEqual([["wallet_connected", { returning: false }]]);
    sessionStorage.clear();
    trackWalletConnected(W);
    expect(track).toHaveBeenLastCalledWith("wallet_connected", { returning: true });
  });
  it("keeps the FIRST connect time, not the latest", () => {
    trackWalletConnected(W);
    vi.setSystemTime(new Date("2026-12-22T10:05:00Z"));
    sessionStorage.clear();
    trackWalletConnected(W);
    const state = JSON.parse(localStorage.getItem(FUNNEL_STORAGE_KEY)!);
    expect(state.connectedAt[W]).toBe(new Date("2026-12-22T10:00:00Z").getTime());
  });
});

describe("first_fill and connect_to_first_trade", () => {
  it("sends first_fill and the connect-to-trade seconds on a wallet's first fill, then never again", () => {
    trackWalletConnected(W);
    track.mockClear();
    vi.setSystemTime(new Date("2026-12-22T10:02:30Z"));
    trackFirstFill({ wallet: W, market: M, side: "long", funded: true });
    expect(track.mock.calls).toEqual([
      ["first_fill", { market: M, side: "long", funded: true }],
      ["connect_to_first_trade", { seconds: 150, market: M }],
    ]);
    track.mockClear();
    trackFirstFill({ wallet: W, market: M, side: "short", funded: false });
    expect(track).not.toHaveBeenCalled();
  });
  it("sends first_fill alone when this browser never saw the wallet connect", () => {
    trackFirstFill({ wallet: W, market: M, side: "short", funded: false });
    expect(track.mock.calls).toEqual([["first_fill", { market: M, side: "short", funded: false }]]);
  });
  it("is per wallet: a second wallet gets its own first fill", () => {
    trackFirstFill({ wallet: W, market: M, side: "long", funded: false });
    trackFirstFill({ wallet: "Wallet2", market: M, side: "long", funded: false });
    expect(track.mock.calls.filter(([n]) => n === "first_fill")).toHaveLength(2);
  });
  it("sends nothing without a wallet (mock mode / disconnected)", () => {
    trackFirstFill({ wallet: null, market: M, side: "long", funded: false });
    expect(track).not.toHaveBeenCalled();
  });
});

describe("privacy", () => {
  it("no event carries the wallet address", () => {
    trackWalletConnected(W);
    trackFirstFill({ wallet: W, market: M, side: "long", funded: true });
    expect(JSON.stringify(track.mock.calls)).not.toContain(W);
  });
});

describe("storage failures", () => {
  it("still sends (possibly repeated) when storage throws, and never throws itself", () => {
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("denied"); });
    expect(() => { trackWizardStarted({ resumed: false }); trackMarketCreated(M); trackFirstFill({ wallet: W, market: M, side: "long", funded: false }); }).not.toThrow();
    expect(track).toHaveBeenCalled();
    spy.mockRestore();
    set.mockRestore();
  });
});
