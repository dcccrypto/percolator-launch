// @vitest-environment happy-dom
/** Order of markets and order size: own markets first, a default size that fits, "too large: max about X". */
import { describe, it, expect, vi } from "vitest";
import { screen, fireEvent, cleanup } from "@testing-library/react";
import { PublicKey, Keypair } from "@solana/web3.js";

vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { renderTrade, byId, someone } from "../helpers/trade-page";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView, maxOrderQty, type LimitsInput, type RiskCfg } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { tradeGate, defaultOrderSize, FALLBACK_ORDER_SIZE } from "@/lib/engine/addons/views/quote";
import { orderMarkets, startsOpen } from "@/lib/engine/addons/views/market-order";
import { formatUnits } from "@/lib/engine/units";
const U = 1_000_000n;
const k = PublicKey.default;
const cfg: RiskCfg = {
  bump: 255, venueMode: 0, attMaxTier: 1, version: 1, percolator: k, dex: k, market: k, lpPortfolio: k, riskAuth: k, lpAuth: k, riskKey: k, marketId: 0n, lambdaBps: 10_000n, kinkBps: 5_000n,
  utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, lTier: 2000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n], epochSlots: 12n, minAgeSlots: 500n,
  t0Slot: 100n, ceilX100: 200n, ceilSlot: 100n, badDebtSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, rcLong: 0n, rcShort: 0n, lastTarget: 500n, rxLong: k, rxShort: k, padBps: 2000n, rxHeldL: 0n, rxHeldS: 0n,
};
const baseInput: LimitsInput = { cfg, lpEquity: 10_000n * U, lpSigned: 0n, nowSlot: 300n, market: { markPrice: 100n * U, imBps: 500n, mmBps: 250n, minMm: U, status: 0, oiLong: 0n, oiShort: 0n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n } };
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: U, oiShort: U, rawBasisLong: U, rawBasisShort: U, maxStaleness: 600n, premiumRaw: PREM_ZERO + 400n };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const baseItem = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Test market", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: k,
  limits: limitsView(baseInput), limitsInput: baseInput, riskCfg: k, position: { side: "long", notional: 1_000n * U }, nowSlot: 300n, ...o,
});

const input = baseInput, item = baseItem;
const show = async (it: MarketItem) => { cleanup(); __forgetTypedForTest(); await renderTrade(it, { wallet: someone(), LeanTrade }); };
const key = () => Keypair.generate().publicKey;
const M = (label: string, o: Partial<MarketItem> = {}) => item({ label, address: key(), position: null, ...o });

describe("market order and collapse (F6, F7)", () => {
  const me = key(), other = key();
  const a = M("a"), b = M("b", { position: { side: "long", notional: 5n } }), c = M("c", { creator: me }), d = M("d", { creator: other }), e = M("e", { creator: me, position: { side: "short", notional: 1n } });
  it("created markets first, then positions, then the rest, chain order kept inside each group", () => {
    expect(orderMarkets([a, b, c, d, e], me).map((x) => x.label)).toEqual(["c", "e", "b", "a", "d"]);
    expect(orderMarkets([a, b, c], null).map((x) => x.label)).toEqual(["b", "a", "c"]);
  });
  it("the first market and own / position markets start open, the rest collapsed", () => {
    expect([a, b, c, e].map((m) => startsOpen(m, 1, me))).toEqual([false, true, true, true]);
    expect(startsOpen(a, 0, me)).toBe(true);
    expect(startsOpen(a, 1, me)).toBe(false);
  });
});

describe("order size (F2)", () => {
  const input = { ...baseInput, nowSlot: 1000n }; // past the age gate: new positions are open
  const item = (o: Partial<MarketItem>) => baseItem({ limitsInput: input, ...o });
  it("the default is about 10% of the max opening size (2 significant digits, rounded down); unknown room: a small fixed size", () => {
    const max = Math.min(Number(maxOrderQty(input, { buys: true, equity: 10n ** 30n })), Number(maxOrderQty(input, { buys: false, equity: 10n ** 30n })));
    expect(max).toBeGreaterThan(0);
    const d = defaultOrderSize(input), q = Number(d) * 1e6;
    expect(q).toBeLessThanOrEqual(max / 10);
    expect(q).toBeGreaterThan(max / 10 * 0.89);
    expect(tradeGate(input, true, BigInt(Math.round(q))).block).toBeNull();
    expect(defaultOrderSize(null)).toBe(FALLBACK_ORDER_SIZE);
    expect(defaultOrderSize({ ...input, lpEquity: 0n })).toBe(FALLBACK_ORDER_SIZE);
  });
  it("the size box starts at the default, and a typed size sticks", async () => {
    await show(item({}));
    const box = byId("lean-size-input");
    expect(box.value).toBe(defaultOrderSize(input));
    expect(box.value).not.toBe("1");
    fireEvent.change(box, { target: { value: "3" } });
    expect(box.value).toBe("3");
  });
  it("an order above the max says 'too large: max about X' (not 'wait'); a size that fits is not blocked", async () => {
    const max = maxOrderQty(input, { buys: true, equity: 10n ** 30n });
    const g = tradeGate(input, true, max * 5n);
    expect(g.block).toContain(`too large: max about ${formatUnits(max, 6, 6)}`);
    expect(g.block).not.toMatch(/wait for the next update/);
    expect(tradeGate(input, true, max).block).toBeNull();
    // the ticket shows it, with the order button off
    await show(item({}));
    fireEvent.change(byId("lean-size-input"), { target: { value: formatUnits(max * 5n, 6, 6) } });
    expect(screen.getByTestId("lean-ticket-block").textContent).toMatch(/too large: max about/);
    expect(byId("lean-open-submit")).toBeDisabled();
  });
  it("no room at all on a side (capacity 0): says so and does not tell the user to try a smaller size", () => {
    const g = tradeGate({ ...input, lpEquity: 0n }, true, U);
    expect(g.block).toMatch(/No room on this side right now/);
    expect(g.block).not.toMatch(/Try a smaller size/);
  });
  it("when no size would fit (market not open yet), waiting is still the advice", () => {
    const early = { ...input, nowSlot: 1n };
    expect(tradeGate(early, true, U).block).toMatch(/wait for the next update/);
  });
});
