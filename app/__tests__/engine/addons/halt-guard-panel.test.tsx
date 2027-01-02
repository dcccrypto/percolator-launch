// @vitest-environment happy-dom
/** FeedRelay halt guard on the order ticket: a halted market turns Buy / Sell off for opens with the halt line; a reduction and Close stay on. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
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
import { renderTrade, byId, side, typeSize, someone, page, seatDesk } from "../helpers/trade-page";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { HALTED_LINE } from "@/lib/engine/addons/views/quote";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";

afterEach(() => { cleanup(); __forgetTypedForTest(); page.desk = {}; });
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: k(),
  limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, bySeat: true, status: 0, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
});
const typeMoney = (v: string) => fireEvent.change(byId("seat-money"), { target: { value: v } });
const show = (it: MarketItem) => renderTrade(it, { wallet: someone(), LeanTrade });

describe("order ticket on a halted feed", () => {
  it("flat wallet: Long and Short off with the halt line", async () => {
    await show(item({ halted: true }));
    for (const buys of [true, false]) {
      side(buys); typeMoney("10");
      expect(byId("seat-submit")).toBeDisabled();
      expect(byId("seat-stop").textContent).toBe(HALTED_LINE);
    }
  });
  it("long holder: Short (a reduction) and Close stay on, Long (an increase) is off", async () => {
    const lim = { ...fixtureLimits, taker: { signed: 20n * U, recSigned: 20n * U } };
    const view = seatDesk().view, pos = { side: "long", size: 20n * U, closeSize: 20n * U, notional: 2_000n * U, pnl: 0n };
    page.desk = { view: { ...view, account: { ...view.account, equity: 5_000n * U, capital: 5_000n * U, positions: [pos] } } };
    const held = (halted: boolean) => item({ halted, limitsInput: lim, limits: limitsView(lim) });
    await show(held(false)); typeMoney("500"); // more on the side that is held
    expect(byId("seat-submit")).toBeEnabled(); // unhalted, the increase is on
    cleanup(); __forgetTypedForTest();
    await show(held(true)); typeMoney("500");
    expect(byId("seat-submit")).toBeDisabled();
    expect(byId("seat-stop").textContent).toBe(HALTED_LINE);
    side(false); typeSize("500"); // the other side, in dollars: 5 tokens, less than what is held
    expect(byId("seat-submit")).toBeEnabled();
    expect(byId("seat-open-close")).toBeEnabled();
  });
  it("not halted: Long and Short on", async () => {
    await show(item({ halted: false }));
    for (const buys of [true, false]) { side(buys); typeMoney("10"); expect(byId("seat-submit")).toBeEnabled(); }
    expect(screen.queryByTestId("seat-stop")).toBeNull();
  });
});
