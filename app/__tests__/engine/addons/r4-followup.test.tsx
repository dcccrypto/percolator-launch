// @vitest-environment happy-dom
/** Review round 4 on #4051 (N1): the per-case no-prices line. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradeGate, noPricesLine, NO_PRICES_LINE, NO_PRICES_LINE_CLOSE_ON } from "@/lib/engine/addons/views/quote";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { renderTrade, byId, someone, page, seatDesk } from "../helpers/trade-page";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fundingView } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";

vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("@/hooks/lean/addons/useSeat", async (orig) => (await import("../helpers/trade-page")).seat(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));
afterEach(() => { cleanup(); page.desk = {}; });
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

describe("N1: the no-prices line says what is true about Close", () => {
  it("tradeGate: position known -> the line does not say Close is off; unknown -> it does", () => {
    expect(tradeGate(null, true, U, false, true).block).toBe(NO_PRICES_LINE_CLOSE_ON);
    expect(tradeGate(null, true, U).block).toBe(NO_PRICES_LINE);
    expect(NO_PRICES_LINE_CLOSE_ON).toMatch(/Close position stays on/); expect(NO_PRICES_LINE_CLOSE_ON).not.toMatch(/Close are off/);
    expect(NO_PRICES_LINE).toMatch(/Close are off/); expect(noPricesLine(true)).toBe(NO_PRICES_LINE_CLOSE_ON);
  });
  const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: 0n as never };
  const item = (o: Partial<MarketItem>): MarketItem => ({
    address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm as never, 1040n), relayCfg: null,
    limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, bySeat: true, status: 0, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, ...o,
  });
  it("ticket: with a position Close is on and the line says so; without one there is no Close and the line says so", async () => {
    const view = seatDesk().view;
    page.desk = { view: { ...view, account: { ...view.account, positions: [{ side: "long", size: U, closeSize: U, notional: 100n * U, pnl: 0n }] } } };
    await renderTrade(item({ limitsInput: null, limits: null }), { wallet: someone(), LeanTrade });
    expect(byId("seat-open-close")).toBeEnabled();
    expect(byId("seat-stop").textContent).toBe(NO_PRICES_LINE_CLOSE_ON);
    cleanup(); __forgetTypedForTest(); page.desk = {};
    await renderTrade(item({ limitsInput: null, limits: null }), { wallet: someone(), LeanTrade });
    expect(screen.queryByTestId("seat-open-close")).toBeNull();
    expect(byId("seat-stop").textContent).toBe(NO_PRICES_LINE);
  });
});
