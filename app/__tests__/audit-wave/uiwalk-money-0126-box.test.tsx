// @vitest-environment happy-dom
/** uiwalk-money-0126 8: the box that opens a market knows what the wallet holds. A balance that was not read refuses nothing. */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), M = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const trading = { stage: "no-risk", lpEquity: 0n, lpAuth: null };
const item = { address: M, label: "M", markPrice: 100n * U, funding: fundingView(null as never, fm as never, 1040n), relayCfg: null, limits: null, limitsInput: fixtureLimits, riskCfg: null, position: null, nowSlot: 300n, creator: me, trading, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 100n * U } } as unknown as MarketItem;
const show = (walletBalance?: bigint | null) => { render(<EnableTradingBox item={item} id="x" busy={false} connected wallet={me} onEnable={() => {}} walletBalance={walletBalance} />); fireEvent.change(screen.getByTestId("enable-lp-x"), { target: { value: "999999999999" } }); return screen.getByTestId("enable-submit-x") as HTMLButtonElement; };
afterEach(cleanup);

describe("more than the wallet holds", () => {
  it("is refused with words, and the button is off", () => { expect(show(5_000n * U).disabled).toBe(true); expect(screen.getByTestId("enable-refusals-x").textContent).toMatch(/wallet|balance/i); });
  it("a balance that was not read is not taken for none", () => { expect(show(null).disabled).toBe(false); });
});
