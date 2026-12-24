// @vitest-environment happy-dom
/** The Market limits panel warns when another party also created a risk controller for the market, and only ever trades through the item's selected (canonical) cfg. */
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
const canonical = k(), hostile = k();
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Launched market", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: null,
  limits: null, limitsInput: fixtureLimits, riskCfg: canonical, position: { side: "long", notional: 1_000n * U }, nowSlot: 300n, trading: { stage: "ready", lpEquity: 5_000n * U, rx: { long: U, short: U }, lpAuth: k() }, ...o,
});
const data = (items: MarketItem[], trade = vi.fn(async () => {}), closePosition = vi.fn(async () => {})) =>
  ({ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade, closePosition });
const WARN = "Another party also created a risk controller for this market. Trading on the creator's one.";

describe("MarketLimitsPanel: more than one risk controller on a market", () => {
  it("shows the plain warning and names the other controller; Buy / Sell / Close go to the creator's cfg only", () => {
    const trade = ended(), closePosition = vi.fn(async () => {});
    const it0 = item({ riskCfgWarning: WARN, riskCfgOthers: [{ address: hostile, lpAuth: k(), reason: "its LP authority is not the market creator" }] });
    render(<MarketLimitsList connected data={data([it0], trade, closePosition)} />);
    const id = "111111";
    expect(screen.getByTestId(`risk-cfg-warning-${id}`).textContent).toContain(WARN);
    expect(screen.getByTestId(`risk-cfg-warning-${id}`).getAttribute("role")).toBe("alert");
    expect(screen.getByTestId(`risk-cfg-others-${id}`).textContent).toContain(hostile.toBase58().slice(0, 4));
    fireEvent.change(screen.getByTestId(`trade-size-${id}`), { target: { value: "1" } }); // the box now starts at a size that fits the market
    fireEvent.click(screen.getByTestId(`trade-buy-${id}`));
    expect(trade).toHaveBeenCalledWith(canonical, true, 1_000_000n, quoteFor(fixtureLimits, true, 1_000_000n)!.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-sell-${id}`));
    expect(trade).toHaveBeenLastCalledWith(canonical, false, 1_000_000n, quoteFor(fixtureLimits, false, 1_000_000n)!.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-close-${id}`));
    expect(closePosition).toHaveBeenCalledWith(canonical);
    for (const c of [...trade.mock.calls.map((x) => x[0]), ...closePosition.mock.calls.map((x) => x[0])]) expect((c as PublicKey).equals(hostile)).toBe(false);
    cleanup();
  });
  it("only a non-canonical cfg exists: the warning is shown and nothing can be traded", () => {
    const it0 = item({ riskCfg: null, position: null, trading: { stage: "no-risk", lpEquity: 0n, rx: { long: 0n, short: 0n }, lpAuth: null },
      riskCfgWarning: "A risk controller exists for this market, but not the creator's one, so it will not be used.", riskCfgOthers: [{ address: hostile, lpAuth: k(), reason: "x" }] });
    render(<MarketLimitsList connected data={data([it0])} />);
    const id = "111111";
    expect(screen.getByTestId(`risk-cfg-warning-${id}`).textContent).toMatch(/not the creator's one/);
    expect(screen.getByTestId(`trade-buy-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-sell-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`trade-close-${id}`)).toBeDisabled();
    cleanup();
  });
  it("no warning element when there is nothing to warn about", () => {
    render(<MarketLimitsList connected data={data([item({ riskCfgWarning: null })])} />);
    expect(screen.queryByTestId("risk-cfg-warning-111111")).toBeNull();
    expect(screen.queryByTestId("risk-cfg-others-111111")).toBeNull();
    cleanup();
  });
});
