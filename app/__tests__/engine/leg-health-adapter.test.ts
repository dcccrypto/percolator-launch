// @vitest-environment node
/** The adapter carries each position's own health and the account figure, read from a chain in the rewritten Core's layouts (helpers/rewrite-chain.ts). */
import { describe, it, expect } from "vitest";
import { companions, parseMarket, parsePortfolio, type Market } from "@percolator/lean";
import { closeLine, seatAccount } from "@/lib/engine/addons/seat/read";
import { LeanAdapter } from "@/lib/engine/lean";
import { portfolioHealth } from "@/lib/engine/leg-health";
import { FixtureConnection, type Fixture } from "./helpers/fixture-connection";
import { BTC_MARK, ETH_ENTRY_K, SLOT, key, marketBytes, portfolioBytes, rewriteDeployment, rewriteFixture } from "./helpers/rewrite-chain";

const deployment = rewriteDeployment();
const adapterOn = (fx: Fixture) => new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment);
/** the account view of one portfolio of the fixture, from the state as it was read (LeanAdapter.accountOf) */
const view = (fx: Fixture, name: string) => {
  const bytes = (n: string) => Buffer.from(fx.accounts.find((a) => a.address === key(n).toBase58())!.b64, "base64");
  const markets = new Map(["BTC", "ETH"].map((s) => [key(s).toBase58(), parseMarket(bytes(s))]));
  return adapterOn(fx).accountOf(key(`${name}-portfolio`), parsePortfolio(bytes(`${name}-portfolio`)), markets, SLOT);
};

describe("EngineAccount.health", () => {
  it("every open position has its own health and a liquidation price; the account figure is the old equity", () => {
    const acct = view(rewriteFixture(), "holder");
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
  it("a seat on a user's token is closed earlier: its liquidation price is where the program's line is", () => {
    const lean = adapterOn(rewriteFixture()), at = key("ETH"), qty = 1_000_000n, U = 1_000_000n, RC = companions.riskController;
    const plain = { ...parseMarket(marketBytes({ marketId: 2n, mark: 100n * U })), imBps: 2_000n, mmBps: 1_000n, maxMoveBps: 5n }, user: Market = { ...plain, maxMoveBps: 90n };
    expect([RC.isUserMarket(plain), RC.isUserMarket(user), closeLine(user, true)]).toEqual([false, true, 1_250n]);
    const p = parsePortfolio(portfolioBytes({ owner: key("holder"), capital: 20n * U, legs: [{ market: at, marketId: 2n, side: 1, rawBasis: qty, entryK: plain.kLong, mm: 10n * U, im: 20n * U }] })); // one unit long at 100 with 30 in all
    const liq = (m: Market) => seatAccount({ lean }, key("holder-portfolio"), p, new Map([[at.toBase58(), m]]), m.lastOracleSlot).positions[0]!, close = (a: bigint, b: bigint) => (a > b ? a - b : b - a) <= 2n;
    // 30 + (P - 100) = line x P
    expect(close(liq(user).health!.liqPrice!, (70n * U * 10_000n) / 8_750n)).toBe(true); expect(close(liq(plain).health!.liqPrice!, (70n * U * 10_000n) / 9_000n)).toBe(true);
    expect(liq(user).maintenanceMargin).toBe(10n * U); // what Core itself holds is shown as it is
  });
  it("an account with no open position has no health to show on any row", () => {
    const acct = view(rewriteFixture(), "idle");
    expect(acct.positions).toEqual([]);
    expect(acct.health).toBeUndefined();
  });
  it("the unpaid gain of a closed position counts: its market is taken into the figure", () => {
    const fx = rewriteFixture(), row = fx.accounts.find((a) => a.address === key("holder-portfolio").toBase58())!;
    row.b64 = portfolioBytes({ owner: key("holder"), capital: 1_000_000_000n, legs: [
      { market: key("ETH"), marketId: 2n, side: 1, rawBasis: 1_000_000n, entryK: ETH_ENTRY_K, mm: 150_000_000n, im: 300_000_000n },
      { market: key("BTC"), marketId: 1n, side: 0, rawBasis: 0n, posPnl: 7_000_000n, mm: 0n, im: 0n },
    ] }).toString("base64");
    // the market's books owe that gain (and hold nothing to pay it with)
    fx.accounts.find((a) => a.address === key("BTC").toBase58())!.b64 = marketBytes({ marketId: 1n, mark: BTC_MARK, totalPosPnl: 7_000_000n }).toString("base64");
    const acct = view(fx, "holder");
    expect(acct.positions.map((p) => p.symbol)).toEqual(["ETH"]);
    expect(acct.equity).toBe(1_000_000_000n + 150_000_000n + 100_000_000n + 7_000_000n);
    expect(acct.health!.account.equity).toBe(acct.equity);
    expect(acct.healthState!.markets.has(key("BTC").toBase58())).toBe(true);
  });
});
