// @vitest-environment node
/** LeanAdapter reads over a real captured chain state (GREEN local e2e snapshot "opened"): maps Lean accounts to the engine-neutral views. */
import { describe, it, expect } from "vitest";
import { MktOff, explainLeanError, legCloseCapU64, parseMarket } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { FixtureConnection } from "./helpers/fixture-connection";
import { rewriteDeployment, rewriteFixture } from "./helpers/rewrite-chain";

const deployment = rewriteDeployment();
const fx = rewriteFixture();
const adapter = new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment);

/** the account view of a portfolio as the seat reads make it: its state and its legs' markets, read off the chain (LeanAdapter.accountOf) */
type Holder = Awaited<ReturnType<LeanAdapter["client"]["findPortfolios"]>>[number];
async function viewOf(a: LeanAdapter, holder: Holder) {
  const markets = new Map(await Promise.all(holder.data.legs.map(async (l) => [l.market.toBase58(), parseMarket(Buffer.from((await a.conn.getAccountInfo(l.market))!.data))] as const)));
  return a.accountOf(holder.address, holder.data, markets, BigInt(await a.conn.getSlot("confirmed")));
}

describe("LeanAdapter (fixture-backed)", () => {
  it("declares what Lean supports today and what waits on the launcher companion", () => {
    expect(adapter.capabilities).toEqual({ listMarkets: true, account: true, depositWithdraw: true, trade: true, createMarket: false, legacyHooks: false });
  });
  it("getMarkets: BTC + ETH, active, positive mark, oracle age relative to the fixture slot", async () => {
    const ms = await adapter.getMarkets();
    expect(ms.map((m) => m.symbol).sort()).toEqual(["BTC", "ETH"]);
    for (const m of ms) { expect(m.status).toBe("active"); expect(m.markPrice).toBeGreaterThan(0n); expect(m.address.toBase58()).toBe(deployment.markets[m.symbol].market.toBase58()); expect(m.oracleAgeSlots).not.toBeNull(); }
  });
  it("account views carry side, size, notional and PnL consistent with the leg and the market's K", async () => {
    const rows = await adapter.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && adapter.client.symbolOf(l.market, l.marketId) === "ETH"))!;
    const acct = await viewOf(adapter, holder);
    expect(acct.address.toBase58()).toBe(holder.address.toBase58());
    expect(acct.capital).toBe(holder.data.capital);
    const eth = acct.positions.find((p) => p.symbol === "ETH")!;
    expect(eth.side).toBe("long");
    expect(eth.rawSize).toBeGreaterThan(0n);
    expect(eth.size).toBeGreaterThan(0n);
    const mark = (await adapter.getMarkets()).find((m) => m.symbol === "ETH")!.markPrice;
    expect(eth.notional).toBeGreaterThan((eth.size * mark) / 1_000_000n - 2n); // ceil of size*mark/POS_SCALE
    expect(eth.notional).toBeLessThanOrEqual((eth.size * mark) / 1_000_000n + 1n);
    expect(eth.pnl).toBe(eth.unsettledPnl + eth.bookedPnl);
    expect(acct.equity).toBe(acct.capital + acct.lockedMargin + acct.positions.reduce((s, p) => s + p.pnl, 0n));
  });
  it("A-1: closeSize is Core's legCloseCapU64 (effective close cap): = rawSize on an unreduced side, floor(raw * oi / rawSide) once the side is ADL-reduced", async () => {
    const rows = await adapter.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && adapter.client.symbolOf(l.market, l.marketId) === "ETH"))!;
    const plain = (await viewOf(adapter, holder)).positions.find((p) => p.symbol === "ETH")!;
    expect(plain.closeSize).toBe(plain.rawSize);
    // same chain state with the ETH long side ADL-reduced to 3/5 of its raw basis (MktOff.oiLong, MktOff.rawBasisLong)
    const fx2 = rewriteFixture();
    const acct = fx2.accounts.find((x) => x.address === deployment.markets.ETH.market.toBase58())!;
    const buf = Buffer.from(acct.b64, "base64");
    const rawSide = buf.readBigUInt64LE(MktOff.rawBasisLong), oi = (rawSide * 3n) / 5n;
    buf.writeBigUInt64LE(oi, MktOff.oiLong);
    acct.b64 = buf.toString("base64");
    const reduced = new LeanAdapter(new FixtureConnection(fx2).asConnection(), deployment);
    const eth = (await viewOf(reduced, holder)).positions.find((p) => p.symbol === "ETH")!;
    expect(eth.rawSize).toBe(plain.rawSize);
    expect(eth.closeSize).toBe((plain.rawSize * oi) / rawSide);
    expect(eth.closeSize!).toBeLessThan(eth.rawSize);
    expect(eth.closeSize!).toBeLessThanOrEqual(eth.size); // size is the ceil of the same quantity
  });
  it("legCloseCapU64 (the SDK's, which the adapter reports as closeSize) mirrors the Core (0 on an empty side, min(raw, oi) at oi == raw, floor otherwise, never above oi)", () => {
    expect(legCloseCapU64(0n, 5n, 5n)).toBe(0n); expect(legCloseCapU64(5n, 0n, 5n)).toBe(0n); expect(legCloseCapU64(5n, 5n, 0n)).toBe(0n);
    expect(legCloseCapU64(40n, 100n, 100n)).toBe(40n);
    expect(legCloseCapU64(100_000_000n, 60_000_000n, 100_000_000n)).toBe(60_000_000n);
    expect(legCloseCapU64(2n, 3n, 5n)).toBe(1n); expect(legCloseCapU64(1n, 3n, 5n)).toBe(0n);
    expect(legCloseCapU64(100n, 10n, 5n)).toBe(10n);
  });
  it("a leg on a market that is NOT in the deployment (a launcher market) is shown and counted in equity, labelled by its address, and flagged foreign", async () => {
    const rows = await adapter.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && adapter.client.symbolOf(l.market, l.marketId) === "ETH"))!;
    const full = await viewOf(adapter, holder);
    const eth = full.positions.find((p) => p.symbol === "ETH")!;
    const partial = new LeanAdapter(new FixtureConnection(fx).asConnection(), { ...deployment, markets: { BTC: deployment.markets.BTC } });
    const acct = await viewOf(partial, holder);
    const ethAddr = deployment.markets.ETH.market.toBase58();
    const row = acct.positions.find((p) => p.foreign)!;
    expect(row).toBeDefined();
    expect(row.symbol).toBe(`Market ${ethAddr.slice(0, 4)}…${ethAddr.slice(-4)}`);
    expect([row.side, row.size, row.notional, row.pnl]).toEqual([eth.side, eth.size, eth.notional, eth.pnl]);
    expect(acct.equity).toBe(full.equity);
  });
  it("transient errors are exactly 106/122/126", () => {
    expect([106, 122, 126, 107, 501, null].map((c) => adapter.isTransientError(c))).toEqual([true, true, true, false, false, false]);
  });
  it("explainError decodes by the program that raised it: the same number means different things in the Core and the maker", () => {
    const line = (program: string) => adapter.explainError({ message: "tx failed", logs: [`Program ${program} invoke [1]`, `Program ${program} failed: custom program error: 0xc8`] });
    const maker = line(deployment.programs.propAmm.toBase58());
    expect(maker).toBe(explainLeanError({ [deployment.programs.propAmm.toBase58()]: "matcher" }, [`Program ${deployment.programs.propAmm.toBase58()} invoke [1]`, `Program ${deployment.programs.propAmm.toBase58()} failed: custom program error: 0xc8`]).line);
    expect(line(deployment.programs.percolator.toBase58())).not.toBe(maker);
  });
});
