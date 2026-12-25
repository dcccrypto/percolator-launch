// @vitest-environment node
/** The adapter carries each position's own health and the account figure, read from a chain in the rewritten Core's layouts (helpers/rewrite-chain.ts). */
import { describe, it, expect } from "vitest";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import { portfolioHealth } from "@/lib/engine/leg-health";
import { FixtureConnection, type Fixture } from "./helpers/fixture-connection";
import { BTC_MARK, ETH_ENTRY_K, key, marketBytes, portfolioBytes, rewriteDeployment, rewriteFixture } from "./helpers/rewrite-chain";

const deployment = rewriteDeployment();
const adapterOn = (fx: Fixture) => new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment, memoryHints());

describe("EngineAccount.health", () => {
  it("every open position has its own health and a liquidation price; the account figure is the old equity", async () => {
    const acct = (await adapterOn(rewriteFixture()).findAccount(key("holder")))!;
    expect(acct.positions.length).toBe(2);
    for (const p of acct.positions) {
      expect(p.health, p.symbol).toBeDefined();
      expect(p.health!.side).toBe(p.side);
      expect(p.marketAddress).toBe(p.health!.market);
      expect(p.health!.status).not.toBe("unknown");
      expect(p.health!.liqPrice === null || p.health!.liqPrice > 0n).toBe(true);
    }
    // capital 1000, locked 150 + 30, +100 not yet booked on the ETH long
    expect(acct.equity).toBe(1_280_000_000n);
    expect(acct.health!.account.equity).toBe(acct.equity);
    expect(acct.health!.account.maintenance).toBe(acct.totalMaintenanceMargin);
    // the stored state reproduces the same figures
    const again = portfolioHealth(acct.healthState!);
    expect(again.account.equity).toBe(acct.equity);
    expect(again.legs.map((l) => l.status)).toEqual(acct.positions.map((p) => p.health!.status));
  });
  it("an account with no open position has no health to show on any row", async () => {
    const acct = (await adapterOn(rewriteFixture()).findAccount(key("idle")))!;
    expect(acct.positions).toEqual([]);
    expect(acct.health).toBeUndefined();
  });
  it("the unpaid gain of a closed position counts: its market is read too", async () => {
    const fx = rewriteFixture(), row = fx.accounts.find((a) => a.address === key("holder-portfolio").toBase58())!;
    row.b64 = portfolioBytes({ owner: key("holder"), capital: 1_000_000_000n, legs: [
      { market: key("ETH"), marketId: 2n, side: 1, rawBasis: 1_000_000n, entryK: ETH_ENTRY_K, mm: 150_000_000n, im: 300_000_000n },
      { market: key("BTC"), marketId: 1n, side: 0, rawBasis: 0n, posPnl: 7_000_000n, mm: 0n, im: 0n },
    ] }).toString("base64");
    // the market's books owe that gain (and hold nothing to pay it with)
    fx.accounts.find((a) => a.address === key("BTC").toBase58())!.b64 = marketBytes({ marketId: 1n, mark: BTC_MARK, totalPosPnl: 7_000_000n }).toString("base64");
    const acct = (await adapterOn(fx).findAccount(key("holder")))!;
    expect(acct.positions.map((p) => p.symbol)).toEqual(["ETH"]);
    expect(acct.equity).toBe(1_000_000_000n + 150_000_000n + 100_000_000n + 7_000_000n);
    expect(acct.health!.account.equity).toBe(acct.equity);
    expect(acct.healthState!.markets.has(key("BTC").toBase58())).toBe(true);
  });
});
