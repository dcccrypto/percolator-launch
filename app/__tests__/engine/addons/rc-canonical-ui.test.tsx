// @vitest-environment happy-dom
/** The Market limits panel only ever trades and closes through the item's risk cfg (the one controller of the market's creator). */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
import { fixtureLimits } from "./limits-fixture";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { ended } from "../ended";
const noop = async () => {};
const canonical = k();
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Launched market", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: null,
  limits: null, limitsInput: fixtureLimits, riskCfg: canonical, position: { side: "long", notional: 1_000n * U }, nowSlot: 300n, trading: { stage: "ready", lpEquity: 5_000n * U, lpAuth: k() }, ...o,
});
const data = (items: MarketItem[], trade = vi.fn(async () => {}), closePosition = vi.fn(async () => {})) =>
  ({ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade, closePosition });
describe("MarketLimitsPanel: orders go to the item's risk controller", () => {
  it("Buy / Sell / Close name the creator's cfg", () => {
    const trade = ended(), closePosition = vi.fn(async () => {});
    render(<MarketLimitsList connected data={data([item({})], trade, closePosition)} />);
    const id = "111111";
    fireEvent.change(screen.getByTestId(`trade-size-${id}`), { target: { value: "1" } }); // the box now starts at a size that fits the market
    fireEvent.click(screen.getByTestId(`trade-buy-${id}`));
    expect(trade).toHaveBeenCalledWith(canonical, true, 1_000_000n, quoteFor(fixtureLimits, true, 1_000_000n)!.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-sell-${id}`));
    expect(trade).toHaveBeenLastCalledWith(canonical, false, 1_000_000n, quoteFor(fixtureLimits, false, 1_000_000n)!.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-close-${id}`));
    expect(closePosition).toHaveBeenCalledWith(canonical);
    cleanup();
  });
  it("no controller yet: nothing can be traded", () => {
    const it0 = item({ riskCfg: null, position: null, trading: { stage: "no-risk", lpEquity: 0n, lpAuth: null } });
    render(<MarketLimitsList connected data={data([it0])} />);
    const id = "111111";
    expect(screen.getByTestId(`trade-buy-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-sell-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-close-${id}`)).toBeDisabled();
    cleanup();
  });
});
