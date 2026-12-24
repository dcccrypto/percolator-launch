// @vitest-environment happy-dom
/** Market limits panel x "Enable trading": state line, Buy / Sell off with the reason until trading is on, the creator's form, named refusals before a prompt. */
import { afterEach, describe, it, expect, vi } from "vitest";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { tradingStateOf, type TradingState } from "@/lib/engine/addons/views/enable";

const U = 1_000_000n;
const creator = Keypair.generate().publicKey, other = Keypair.generate().publicKey, k = PublicKey.default;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const addr = new PublicKey("11111111111111111111111111111112");
const id = "111111";
const margins = { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 150_000_000n };
const stage = (s: "no-risk" | "no-liquidity" | "ready"): TradingState =>
  tradingStateOf({ cfg: s === "no-risk" ? null : { lpAuth: creator }, lpEquity: s === "ready" ? 1000n * U : 0n });
const item = (s: Parameters<typeof stage>[0], o: Partial<MarketItem> = {}): MarketItem => ({
  address: addr, label: "Market 1111…1112", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: k, limits: null, limitsInput: fixtureLimits,
  riskCfg: s === "no-risk" ? null : k, position: null, nowSlot: 300n, creator, trading: stage(s), margins, ...o,
});
import { fixtureLimits } from "./limits-fixture";
const noop = async () => {};
const data = (items: MarketItem[], extra: Record<string, unknown> = {}) => ({ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop, ...extra });

afterEach(() => __forgetTypedForTest());

describe("Enable trading in the Market limits panel", () => {
  it("not set up: the state line, Buy and Sell off with the reason, Close position off, no wallet needed to read it", () => {
    render(<MarketLimitsList connected={false} wallet={null} data={data([item("no-risk")])} />);
    expect(screen.getByTestId(`enable-state-${id}`).textContent).toBe("Not open yet");
    expect(screen.getByTestId(`enable-${id}`).getAttribute("data-stage")).toBe("no-risk");
    expect(screen.getByTestId(`trade-buy-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-sell-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-blocked-${id}`).textContent).toMatch(/This market is not open for trading yet/);
    cleanup();
  });
  it.each(["no-risk", "no-liquidity"] as const)("stage %s: Buy / Sell stay off even with a wallet connected", (s) => {
    render(<MarketLimitsList connected wallet={creator} data={data([item(s)])} />);
    expect(screen.getByTestId(`trade-buy-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-sell-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`enable-${id}`).getAttribute("data-stage")).toBe(s);
    cleanup();
  });
  it("ready: LP provided shown, Buy / Sell on, no blocked line, no form", () => {
    render(<MarketLimitsList connected wallet={creator} data={data([item("ready")])} />);
    expect(screen.getByTestId(`enable-state-${id}`).textContent).toBe("Open. Liquidity 1000 USDC");
    expect(screen.getByTestId(`trade-buy-${id}`)).toBeEnabled();
    expect(screen.queryByTestId(`trade-blocked-${id}`)).toBeNull();
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
    cleanup();
  });
  it("a market without a setup state (base deployment market) is not blocked", () => {
    render(<MarketLimitsList connected wallet={creator} data={data([{ ...item("ready"), trading: undefined, creator: null }])} />);
    expect(screen.getByTestId(`trade-buy-${id}`)).toBeEnabled();
    expect(screen.queryByTestId(`enable-${id}`)).toBeNull();
    cleanup();
  });
  it("another wallet sees who can enable it, and no form", () => {
    render(<MarketLimitsList connected wallet={other} data={data([item("no-risk")])} />);
    expect(screen.getByTestId(`enable-creator-only-${id}`).textContent).toMatch(/its creator can open it/i);
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
    cleanup();
  });
  it("the creator's form: defaults from the market, authorities and exit-window text said, one click sends the choices", () => {
    const enableTrading = vi.fn(async () => {});
    const record = PublicKey.unique(); // the market's Launcher MarketRecord: RC v8c InitRisk needs it
    render(<MarketLimitsList connected wallet={creator} data={data([item("no-risk", { record })], { enableTrading })} />);
    expect((screen.getByTestId(`enable-lp-${id}`) as HTMLInputElement).value).toBe("1000");
    expect((screen.getByTestId(`enable-spread-${id}`) as HTMLInputElement).value).toBe("0.2");
    expect((screen.getByTestId(`enable-lev-${id}`) as HTMLInputElement).value).toBe("10");
    const text = screen.getByTestId(`enable-form-${id}`).textContent!;
    expect(text).toContain("close your whole position"); // PROD-022 exit-window text
    const lock = screen.getByTestId(`enable-lock-${id}`);
    expect(lock.textContent).toMatch(/cannot take liquidity out while anyone has an open position/); expect(lock.textContent).toMatch(/no time limit/);
    expect(lock.closest("details")).toBeNull(); // in view next to the button
    // what can be taken out, said BEFORE the deposit
    expect(text).toMatch(/take your liquidity back whenever nobody has an open position on the market/);
    expect(text).toMatch(/While someone does, all of it stays in, with no time limit/);
    expect(text).not.toMatch(/settlement/);
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "2500" } });
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enableTrading).toHaveBeenCalledWith({ market: addr, creator, record, lpAmount: 2500n * U, spreadBps: 20n, maxLevX100: 1000n, refill: false }, expect.any(Function));
    cleanup();
  });
  it("a choice the program would refuse is named and nothing can be sent: leverage above the market's limit, zero liquidity", () => {
    const enableTrading = vi.fn(async () => {});
    render(<MarketLimitsList connected wallet={creator} data={data([item("no-risk")], { enableTrading })} />);
    fireEvent.change(screen.getByTestId(`enable-lev-${id}`), { target: { value: "11" } });
    expect(screen.getByTestId(`enable-refusals-${id}`).textContent).toMatch(/top leverage \(11x\) is above what this market's margin allows \(10x\)/i);
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`enable-lev-${id}`), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "0" } });
    expect(screen.getByTestId(`enable-refusals-${id}`).textContent).toMatch(/above zero/i);
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled();
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enableTrading).not.toHaveBeenCalled();
    cleanup();
  });
  it("busy or not connected: the button is off; on a half-set-up market it says it continues", () => {
    render(<MarketLimitsList connected={false} wallet={null} data={data([item("no-liquidity")])} />);
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
    cleanup();
    render(<MarketLimitsList connected wallet={creator} data={data([item("no-liquidity")], { busy: "enable trading" })} />);
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`enable-submit-${id}`).textContent).toBe("Add liquidity");
    cleanup();
    // only this button, on a market shown as emptied, may send a plain deposit
    const enableTrading = vi.fn(async () => {});
    render(<MarketLimitsList connected wallet={creator} data={data([item("no-liquidity")], { enableTrading })} />);
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled(); // no start amount: right after a deposit landed the same press must not offer it again
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "1000" } });
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enableTrading).toHaveBeenCalledWith(expect.objectContaining({ market: addr, refill: true }), expect.any(Function));
    cleanup();
  });
});
