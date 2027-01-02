// @vitest-environment happy-dom
/**
 * Persona 3 (creator who launches and leaves):
 * Creator starts launching a user-token market on `/create`, leaves after step 2 (`trading.stage === "no-risk"`),
 * and later opens `/my-markets` (or `/trade/<market>`) where `EnableTradingBox` shows "Finish opening".
 * Spread is hidden inside <details> and defaults to 0.20% (20 bps) instead of the user-token minimum 1.00% (100 bps, MIN_SPREAD_BPS),
 * permanently locking the creator's LP into a 0.20% spread ("It cannot be changed later") that arbitrageurs immediately drain!
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { MIN_SPREAD_BPS } from "@/lib/feeds/rules";
import { choiceProblems, TOKEN_TERMS } from "@/lib/engine/addons/token-launch";
import type { EnableArgs } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";

afterEach(() => { cleanup(); __forgetTypedForTest(); });

const U = 1_000_000n;

describe("P3: EnableTradingBox on /my-markets opens user-token market at 0.20% spread (below 1% MIN_SPREAD_BPS)", () => {
  it("REPRO: clicking 'Finish opening' on an unfinished user-token market submits spreadBps < MIN_SPREAD_BPS (20 bps = 0.20% instead of >= 100 bps = 1.00%)", () => {
    const creator = Keypair.generate().publicKey;
    const market = Keypair.generate().publicKey;
    const record = Keypair.generate().publicKey;
    const mint = Keypair.generate().publicKey.toBase58();
    const item = {
      address: market, label: "PEPE", asset: "PEPE", mint, displaySymbol: "PEPE",
      creator, record, markPrice: 1_000_000n,
      margins: { imBps: TOKEN_TERMS.imBps, mmBps: TOKEN_TERMS.mmBps, tradeFeeBps: TOKEN_TERMS.tradeFeeBps },
      trading: { stage: "no-risk", lpEquity: 0n, lpAuth: null },
      funding: { kind: "none", rule: "" }, relayCfg: null, limits: null, limitsInput: null, riskCfg: null, position: null, nowSlot: 1000n,
    } as unknown as MarketItem;

    const onEnable = vi.fn<(a: EnableArgs) => void>();
    render(<EnableTradingBox item={item} id="m1" busy={false} connected={true} wallet={creator} onEnable={onEnable} />);
    // that box knows neither the spread's limits nor the pool's depth: a token's market is finished where they are
    expect(screen.queryByTestId("enable-submit-m1")).toBeNull();
    expect(screen.getByTestId("enable-finish-m1").getAttribute("href")).toBe("/create");
    expect(onEnable).not.toHaveBeenCalled();
  });

  it("CONTROL: /create's choiceProblems DOES refuse spreadBps = 20n (< 100n MIN_SPREAD_BPS) with explicit arbitrage warning", () => {
    const problems = choiceProblems({ spreadBps: 20n, lpAmount: 1_000n * U, bufAmount: 200n * U });
    expect(problems.some((p) => /spread must be at least 1%/i.test(p))).toBe(true);
  });
});
