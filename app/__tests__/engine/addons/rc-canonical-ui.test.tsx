// @vitest-environment happy-dom
/** /trade only ever trades and closes through the item's risk cfg (the one controller of the market's creator). */
import { describe, it, expect, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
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
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
import { fixtureLimits } from "./limits-fixture";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { quoteFor } from "@/lib/engine/addons/views/quote";
import { ended } from "../ended";
const noop = async () => {};
const canonical = k();
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Launched market", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: null,
  limits: null, limitsInput: fixtureLimits, riskCfg: canonical, position: { side: "long", notional: 1_000n * U }, nowSlot: 300n, trading: { stage: "ready", lpEquity: 5_000n * U, lpAuth: k() }, ...o,
});
const done = () => { cleanup(); __forgetTypedForTest(); };
describe("/trade: orders go to the item's risk controller", () => {
  it("Long / Short / Close name the creator's cfg", async () => {
    const trade = ended(), closePosition = vi.fn(async () => {});
    await renderTrade(item({}), { wallet: someone(), data: { trade, closePosition }, LeanTrade });
    typeSize("1");
    fireEvent.click(byId("lean-open-submit"));
    expect(trade).toHaveBeenCalledWith(canonical, true, 1_000_000n, quoteFor(fixtureLimits, true, 1_000_000n)!.limitPx, expect.any(Function));
    side(false); typeSize("1");
    fireEvent.click(byId("lean-open-submit"));
    expect(trade).toHaveBeenLastCalledWith(canonical, false, 1_000_000n, quoteFor(fixtureLimits, false, 1_000_000n)!.limitPx, expect.any(Function));
    fireEvent.click(byId("lean-close-position"));
    expect(closePosition).toHaveBeenCalledWith(canonical);
    done();
  });
  it("no controller yet: nothing can be traded", async () => {
    await renderTrade(item({ riskCfg: null, position: null, trading: { stage: "no-risk", lpEquity: 0n, lpAuth: null } }), { wallet: someone(), LeanTrade });
    for (const buys of [true, false]) { side(buys); expect(byId("lean-open-submit")).toBeDisabled(); }
    expect(screen.queryByTestId("lean-close-position")).toBeNull();
    done();
  });
});
