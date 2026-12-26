// @vitest-environment happy-dom
/** /trade renders the funding and leverage numbers (fixture data, no validator). */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { PublicKey } from "@solana/web3.js";

vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { renderTrade, byId, side, typeSize, someone } from "../helpers/trade-page";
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
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { ended } from "../ended";
const show = (it: MarketItem, data: Record<string, unknown> = {}, wallet = someone()) => renderTrade(it, { wallet, data, LeanTrade });
const done = () => { cleanup(); __forgetTypedForTest(); };

describe("/trade market figures (fixture data)", () => {
  it("shows the funding sentence with the user's payment, the leverage and capacity lines, the age gate, and to the creator the two update buttons", async () => {
    const creator = someone();
    await show(item({ creator }), {}, creator);
    expect(byId("lean-funding-line").textContent).toBe("Longs pay shorts 0.030% per 8h; you would pay ~$0.30 per 8h on this position");
    const lev = byId("lean-limits").textContent!;
    expect(lev).toContain("Up to 2x on this market right now (market maximum 20x).");
    expect(lev).toContain("The limit rises by 1x each epoch towards 5x");
    expect(lev).toContain("Room left: $10,000 to buy, $10,000 to sell");
    expect(lev).toMatch(/New positions open in about \d+ min/);
    expect(byId("lean-update-funding")).toBeTruthy();
    expect(byId("lean-update-limits")).toBeTruthy();
    done();
    // the keeper sends both on its own: a trader is not asked to
    await show(item({ creator }));
    expect([screen.queryByTestId("lean-update-funding"), screen.queryByTestId("lean-update-limits")]).toEqual([null, null]);
    // what a trader wants to know is in the open
    expect([byId("info-liquidity").textContent, byId("info-room").textContent, byId("info-leverage").textContent]).toEqual([expect.stringContaining("$10,000 takes the other side"), expect.stringContaining("Long up to $10,000 more, short up to $10,000 more"), expect.stringMatching(/rises 1x at a time, up to 5x.*Up to 2×/)]);
    done();
  });
  it("a market without a relay says flat, one without a cap says none; no leverage block without a risk cfg", async () => {
    const flat = item({ funding: fundingView(null, fm, 1040n), relayCfg: null, limits: null, riskCfg: null, position: null, label: "BTC" });
    const none = item({ funding: fundingView(null, { ...fm, fundingCfg: 0n }, 1040n), relayCfg: null, limits: null, riskCfg: null, position: null, label: "ETH" });
    await show(flat);
    expect(byId("lean-funding-line").textContent).toMatch(/fixed small step/);
    expect(byId("lean-funding-line").textContent).not.toMatch(/Longs pay/);
    expect(screen.queryByTestId("lean-limits")).toBeNull();
    expect(screen.queryByTestId("lean-update-funding")).toBeNull();
    done();
    await show(none);
    expect(byId("lean-funding-line").textContent).toMatch(/no funding/);
    done();
  });
  it("wires an actual RC trade and a close-position action to buttons; the exit-window text is shown; there is no Close without a position", async () => {
    const trade = ended(), closePosition = vi.fn(async () => {});
    const open = { ...input, cfg: { ...cfg, minAgeSlots: 0n } }; // the shared fixture is inside the age gate (opens refused): Long / Short are then blocked, see r2-followup
    await show(item({ limitsInput: open, limits: null }), { trade, closePosition });
    expect(byId("lean-market-info").textContent).toContain("close your whole position");
    typeSize("2.5");
    fireEvent.click(byId("lean-open-submit"));
    expect(trade).toHaveBeenCalledWith(k, true, 2_500_000n, quoteFor(open, true, 2_500_000n)!.limitPx, expect.any(Function));
    side(false); typeSize("2.5");
    fireEvent.click(byId("lean-open-submit"));
    expect(trade).toHaveBeenLastCalledWith(k, false, 2_500_000n, quoteFor(open, false, 2_500_000n)!.limitPx, expect.any(Function));
    fireEvent.click(byId("lean-close-position"));
    expect(closePosition).toHaveBeenCalledWith(k);
    done();
    await show(item({ position: null }));
    expect(screen.queryByTestId("lean-close-position")).toBeNull();
    done();
  });
});
