// @vitest-environment happy-dom
/** FeedRelay halt guard on the market card: a halted market turns Buy / Sell off for opens with the halt line; a reduction and Close stay on. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { HALTED_LINE } from "@/lib/engine/addons/views/quote";
import { relayCfgOf } from "@/hooks/lean/addons/useMarketLimits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";

afterEach(() => cleanup());
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: k(),
  limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, ...o,
});
const noop = async () => {};
const data = (items: MarketItem[]) => ({ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop });

describe("market card on a halted feed", () => {
  it("flat wallet: Buy and Sell off with the halt line", () => {
    render(<MarketLimitsList connected data={data([item({ halted: true })])} />);
    expect(screen.getByTestId("trade-buy-111111")).toBeDisabled();
    expect(screen.getByTestId("trade-sell-111111")).toBeDisabled();
    expect(screen.getByTestId("trade-no-quote-111111").textContent).toBe(HALTED_LINE);
  });
  it("long holder: Sell (a reduction) and Close stay on, Buy (an increase) is off", () => {
    const lim = { ...fixtureLimits, taker: { signed: 20n * U, recSigned: 20n * U } }; // the default order size here is 10: a Sell reduces, a Buy grows
    const held = (halted: boolean) => item({ halted, limitsInput: lim, limits: limitsView(lim), position: { side: "long", notional: 1n } });
    render(<MarketLimitsList connected data={data([held(false)])} />);
    expect(screen.getByTestId("trade-buy-111111")).toBeEnabled(); // unhalted, the increase is on
    cleanup();
    render(<MarketLimitsList connected data={data([held(true)])} />);
    expect(screen.getByTestId("trade-buy-111111")).toBeDisabled();
    expect(screen.getByTestId("trade-sell-111111")).toBeEnabled();
    expect(screen.getByTestId("trade-close-111111")).toBeEnabled();
  });
  it("not halted: Buy and Sell on", () => {
    render(<MarketLimitsList connected data={data([item({ halted: false })])} />);
    expect(screen.getByTestId("trade-buy-111111")).toBeEnabled();
    expect(screen.queryByTestId("trade-no-quote-111111")).toBeNull();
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
