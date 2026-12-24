// @vitest-environment happy-dom
/** FeedRelay halt guard on the order ticket: a halted market turns Buy / Sell off for opens with the halt line; a reduction and Close stay on. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { renderTrade, byId, side, typeSize, someone } from "../helpers/trade-page";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { HALTED_LINE } from "@/lib/engine/addons/views/quote";
import { relayCfgOf } from "@/hooks/lean/addons/useMarketLimits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";

afterEach(() => { cleanup(); __forgetTypedForTest(); });
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: k(),
  limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, ...o,
});
const show = (it: MarketItem) => renderTrade(it, { wallet: someone(), LeanTrade });

describe("order ticket on a halted feed", () => {
  it("flat wallet: Long and Short off with the halt line", async () => {
    await show(item({ halted: true }));
    for (const buys of [true, false]) {
      side(buys);
      expect(byId("lean-open-submit")).toBeDisabled();
      expect(byId("lean-ticket-block").textContent).toBe(HALTED_LINE);
    }
  });
  it("long holder: Short (a reduction) and Close stay on, Long (an increase) is off", async () => {
    const lim = { ...fixtureLimits, taker: { signed: 20n * U, recSigned: 20n * U } }; // a size of 10: a Short reduces, a Long grows
    const held = (halted: boolean) => item({ halted, limitsInput: lim, limits: limitsView(lim), position: { side: "long", notional: 1n } });
    await show(held(false)); typeSize("10");
    expect(byId("lean-open-submit")).toBeEnabled(); // unhalted, the increase is on
    cleanup(); __forgetTypedForTest();
    await show(held(true)); typeSize("10");
    expect(byId("lean-open-submit")).toBeDisabled();
    side(false);
    expect(byId("lean-open-submit")).toBeEnabled();
    expect(byId("lean-close-position")).toBeEnabled();
  });
  it("not halted: Long and Short on", async () => {
    await show(item({ halted: false })); typeSize("10");
    expect(byId("lean-open-submit")).toBeEnabled();
    expect(screen.queryByTestId("lean-ticket-block")).toBeNull();
  });
});

describe("relayCfgOf: the send path gets the relay cfg the market list found", () => {
  it("known market: its relay cfg (or null); unknown: undefined (the flow scans)", () => {
    const rc = k(), relay = k();
    const items = [item({ riskCfg: rc, relayCfg: relay }), item({ riskCfg: k(), relayCfg: null })];
    expect(relayCfgOf(items, rc)?.equals(relay)).toBe(true);
    expect(relayCfgOf(items, items[1].riskCfg!)).toBeNull();
    expect(relayCfgOf(items, k())).toBeUndefined();
    expect(relayCfgOf(undefined, rc)).toBeUndefined();
  });
});
