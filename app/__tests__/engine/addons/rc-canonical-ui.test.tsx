// @vitest-environment happy-dom
/** /trade only ever trades through the item's risk cfg (the one controller of the market's creator). */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("@/hooks/lean/addons/useSeat", async (orig) => (await import("../helpers/trade-page")).seat(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { renderTrade, byId, someone, page } from "../helpers/trade-page";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
import { fixtureLimits } from "./limits-fixture";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
const canonical = k();
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Launched market", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: null,
  limits: null, limitsInput: fixtureLimits, riskCfg: canonical, position: { side: "long", notional: 1_000n * U }, nowSlot: 300n, trading: { stage: "ready", lpEquity: 5_000n * U, lpAuth: k() }, ...o,
});
const done = () => { cleanup(); __forgetTypedForTest(); };
describe("/trade: orders go to the item's risk controller", () => {
  it("the order box trades through the item's cfg", async () => {
    const trade = vi.fn(async () => true); page.desk = { trade };
    await renderTrade(item({ bySeat: true, status: 0, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n } }), { wallet: someone(), LeanTrade });
    fireEvent.change(byId("seat-money"), { target: { value: "10" } });
    fireEvent.click(byId("seat-submit"));
    expect(trade).toHaveBeenCalledTimes(1);
    expect(page.of?.riskCfg).toBe(canonical);
    done();
  });
  it("no controller yet: nothing can be traded", async () => {
    await renderTrade(item({ riskCfg: null, position: null, trading: { stage: "no-risk", lpEquity: 0n, lpAuth: null } }), { wallet: someone(), LeanTrade });
    expect(byId("lean-ticket-blocked")).toBeTruthy();
    expect([screen.queryByTestId("seat-submit"), screen.queryByTestId("seat-close")]).toEqual([null, null]);
    done();
  });
});
