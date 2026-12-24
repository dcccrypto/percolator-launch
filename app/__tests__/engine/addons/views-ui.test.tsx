// @vitest-environment happy-dom
/** The Market limits panel renders the funding and leverage numbers (fixture data, no validator). */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView, type LimitsInput } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RiskCfg } from "@/lib/engine/addons/views/limits";
import type { RelayCfg } from "@/lib/engine/addons/views/types";

const U = 1_000_000n;
const k = PublicKey.default;
const cfg: RiskCfg = {
  bump: 255, venueMode: 0, attMaxTier: 1, version: 1, percolator: k, dex: k, market: k, lpPortfolio: k, riskAuth: k, lpAuth: k, riskKey: k, marketId: 0n, lambdaBps: 10_000n, kinkBps: 5_000n,
  utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, lTier: 2000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n], epochSlots: 12n, minAgeSlots: 500n,
  t0Slot: 100n, ceilX100: 200n, ceilSlot: 100n, badDebtSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, rcLong: 0n, rcShort: 0n, lastTarget: 500n, rxLong: k, rxShort: k, padBps: 2000n, rxHeldL: 0n, rxHeldS: 0n,
};
const input: LimitsInput = { cfg, lpEquity: 10_000n * U, lpSigned: 0n, nowSlot: 300n, market: { markPrice: 100n * U, imBps: 500n, mmBps: 250n, minMm: U, status: 0, oiLong: 0n, oiShort: 0n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n } };
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: U, oiShort: U, rawBasisLong: U, rawBasisShort: U, maxStaleness: 600n, premiumRaw: PREM_ZERO + 400n };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Test market", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: k,
  limits: limitsView(input), limitsInput: input, riskCfg: k, position: { side: "long", notional: 1_000n * U }, nowSlot: 300n, ...o,
});
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { ended } from "../ended";
const noop = async () => {};

describe("MarketLimitsPanel (fixture data)", () => {
  it("shows the funding sentence with the user's payment, the leverage and capacity lines, the age gate and the keeper buttons", () => {
    render(<MarketLimitsList connected data={{ items: [item({})], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop }} />);
    const id = "111111";
    expect(screen.getByTestId(`funding-${id}`).textContent).toBe("Longs pay shorts 0.030% per 8h; you would pay ~$0.30 per 8h on this position");
    const lev = screen.getByTestId(`leverage-${id}`).textContent!;
    expect(lev).toContain("Up to 2x on this market right now (market maximum 20x).");
    expect(lev).toContain("The limit rises by 1x each epoch towards 5x");
    expect(lev).toContain("Room left: $10,000 to buy, $10,000 to sell");
    expect(lev).toMatch(/New positions open in about \d+ min/);
    expect(screen.getByTestId(`update-funding-${id}`)).toBeTruthy();
    expect(screen.getByTestId(`update-limits-${id}`)).toBeTruthy();
    cleanup();
  });
  it("a market without a relay says flat, one without a cap says none; no leverage block without a risk cfg", () => {
    const flat = item({ funding: fundingView(null, fm, 1040n), relayCfg: null, limits: null, riskCfg: null, position: null, label: "BTC" });
    const none = item({ funding: fundingView(null, { ...fm, fundingCfg: 0n }, 1040n), relayCfg: null, limits: null, riskCfg: null, position: null, label: "ETH", address: new PublicKey("So11111111111111111111111111111111111111112") });
    render(<MarketLimitsList connected={false} data={{ items: [flat, none], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop }} />);
    fireEvent.click(screen.getByTestId("limits-toggle-So1111")); // the second card starts collapsed
    expect(screen.getByTestId("funding-111111").getAttribute("data-kind")).toBe("flat");
    expect(screen.getByTestId("funding-111111").textContent).toMatch(/fixed small step/);
    expect(screen.getByTestId("funding-111111").textContent).not.toMatch(/Longs pay/);
    expect(screen.getByTestId("funding-So1111").getAttribute("data-kind")).toBe("none");
    expect(screen.getByTestId("funding-So1111").textContent).toMatch(/no funding/);
    expect(screen.queryByTestId("leverage-111111")).toBeNull();
    expect(screen.queryByTestId("update-funding-111111")).toBeNull();
    cleanup();
  });
  it("wires an actual RC trade and a close-position action to buttons; the exit-window text is shown; Close is disabled without a position", () => {
    const trade = ended(), closePosition = vi.fn(async () => {});
    const open = { ...input, cfg: { ...cfg, minAgeSlots: 0n } }; // the shared fixture is inside the age gate (opens refused): Buy / Sell are then blocked, see r2-followup
    const data = { items: [item({ limitsInput: open })], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade, closePosition };
    render(<MarketLimitsList connected data={data} />);
    const id = "111111";
    expect(screen.getByTestId(`exit-window-${id}`).textContent).toContain("close your whole position");
    fireEvent.change(screen.getByTestId(`trade-size-${id}`), { target: { value: "2.5" } });
    fireEvent.click(screen.getByTestId(`trade-buy-${id}`));
    expect(trade).toHaveBeenCalledWith(k, true, 2_500_000n, quoteFor(open, true, 2_500_000n)!.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-sell-${id}`));
    expect(trade).toHaveBeenLastCalledWith(k, false, 2_500_000n, quoteFor(open, false, 2_500_000n)!.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-close-${id}`));
    expect(closePosition).toHaveBeenCalledWith(k);
    cleanup();
    render(<MarketLimitsList connected data={{ ...data, items: [item({ position: null })] }} />);
    expect(screen.getByTestId(`trade-close-${id}`)).toBeDisabled();
    cleanup();
  });
});
