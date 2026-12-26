// @vitest-environment node
/** LeanAdapter reads over a real captured chain state (GREEN local e2e snapshot "opened"): maps Lean accounts to the engine-neutral views. */
import { describe, it, expect } from "vitest";
import { MktOff, explainLeanError, legCloseCapU64 } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { FixtureConnection } from "./helpers/fixture-connection";
import { rewriteDeployment, rewriteFixture } from "./helpers/rewrite-chain";

const deployment = rewriteDeployment();
const fx = rewriteFixture();
const adapter = new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment);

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
    const acct = (await adapter.findAccount(holder.data.owner))!;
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
    const plain = (await adapter.findAccount(holder.data.owner))!.positions.find((p) => p.symbol === "ETH")!;
    expect(plain.closeSize).toBe(plain.rawSize);
    // same chain state with the ETH long side ADL-reduced to 3/5 of its raw basis (MktOff.oiLong, MktOff.rawBasisLong)
    const fx2 = rewriteFixture();
    const acct = fx2.accounts.find((x) => x.address === deployment.markets.ETH.market.toBase58())!;
    const buf = Buffer.from(acct.b64, "base64");
    const rawSide = buf.readBigUInt64LE(MktOff.rawBasisLong), oi = (rawSide * 3n) / 5n;
    buf.writeBigUInt64LE(oi, MktOff.oiLong);
    acct.b64 = buf.toString("base64");
    const reduced = new LeanAdapter(new FixtureConnection(fx2).asConnection(), deployment);
    const eth = (await reduced.findAccount(holder.data.owner))!.positions.find((p) => p.symbol === "ETH")!;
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
    const full = (await adapter.findAccount(holder.data.owner))!;
    const eth = full.positions.find((p) => p.symbol === "ETH")!;
    const partial = new LeanAdapter(new FixtureConnection(fx).asConnection(), { ...deployment, markets: { BTC: deployment.markets.BTC } });
    const acct = (await partial.findAccount(holder.data.owner))!;
    const ethAddr = deployment.markets.ETH.market.toBase58();
    const row = acct.positions.find((p) => p.foreign)!;
    expect(row).toBeDefined();
    expect(row.symbol).toBe(`Market ${ethAddr.slice(0, 4)}…${ethAddr.slice(-4)}`);
    expect([row.side, row.size, row.notional, row.pnl]).toEqual([eth.side, eth.size, eth.notional, eth.pnl]);
    expect(acct.equity).toBe(full.equity);
  });
  it("a missing account and a stranger's wallet are null; an address that is not a portfolio is refused, not mis-read", async () => {
    const { Keypair } = await import("@solana/web3.js");
    expect(await adapter.getAccount(Keypair.generate().publicKey)).toBeNull();
    expect(await adapter.findAccount(Keypair.generate().publicKey)).toBeNull();
    await expect(adapter.getAccount(deployment.dex)).rejects.toThrow(/Portfolio: account has 80 bytes, expected 904/);
  });
  it("findAccount: a wallet with no account is asked for twice at first, then once in 30 s, and again after invalidateReads (a send)", async () => {
    const { LeanAdapter, memoryHints } = await import("@/lib/engine/lean");
    const { invalidateReads } = await import("@/lib/engine/poll");
    const { Keypair } = await import("@solana/web3.js");
    const a = new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment, memoryHints());
    let scans = 0; const real = a.client.findPortfolios.bind(a.client);
    a.client.findPortfolios = (async (o: Parameters<typeof real>[0]) => { scans++; return real(o); }) as typeof real;
    const stranger = Keypair.generate().publicKey;
    for (let i = 0; i < 5; i++) expect(await a.findAccount(stranger)).toBeNull();
    expect(scans).toBe(2);
    invalidateReads();
    expect(await a.findAccount(stranger)).toBeNull();
    expect(scans).toBe(3);
  });
  it("findAccount: a list that left the wallet's account out, or showed only its old empty one, does not decide", async () => {
    const { memoryHints, LeanAdapter } = await import("@/lib/engine/lean");
    const rows = await adapter.client.findPortfolios(), holder = rows.find((r) => r.data.legs.length > 0)!, { Keypair } = await import("@solana/web3.js");
    for (const short of [[], [{ ...holder, address: Keypair.generate().publicKey, data: { ...holder.data, capital: 0n, legs: [] } }]]) {
      const a = new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment, memoryHints());
      const real = a.client.findPortfolios.bind(a.client); let n = 0;
      a.client.findPortfolios = (async (o: Parameters<typeof real>[0]) => (n++ === 0 ? short : real(o))) as typeof real;
      (await import("@/lib/engine/poll")).invalidateReads();
      expect((await a.findAccount(holder.data.owner))?.address.toBase58()).toBe(holder.address.toBase58());
    }
  });
  it("findAccount: a remembered address is read directly (no owner scan); a wrong or stale hint falls back to the scan and re-learns", async () => {
    const { memoryHints, LeanAdapter } = await import("@/lib/engine/lean");
    const { Keypair } = await import("@solana/web3.js");
    const rows = await adapter.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.length > 0)!;
    const a = new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment, memoryHints());
    let scans = 0; const real = a.client.findPortfolios.bind(a.client);
    a.client.findPortfolios = (async (o: Parameters<typeof real>[0]) => { scans++; return real(o); }) as typeof real;
    a.rememberAccount(holder.data.owner, holder.address);
    expect((await a.findAccount(holder.data.owner))!.address.toBase58()).toBe(holder.address.toBase58());
    expect(scans).toBe(0);
    a.rememberAccount(holder.data.owner, Keypair.generate().publicKey);                  // hint points at nothing
    expect((await a.findAccount(holder.data.owner))!.address.toBase58()).toBe(holder.address.toBase58());
    expect(scans).toBe(2); // the first look at a wallet asks twice
    const other = rows.find((r) => !r.data.owner.equals(holder.data.owner))!;
    a.rememberAccount(holder.data.owner, other.address);                                 // hint points at SOMEONE ELSE's portfolio: refused
    expect((await a.findAccount(holder.data.owner))!.address.toBase58()).toBe(holder.address.toBase58());
    expect(scans).toBe(3);
    expect((await a.findAccount(holder.data.owner))!.address.toBase58()).toBe(holder.address.toBase58());   // re-learned: no further scan
    expect(scans).toBe(3);
  });
  it("plans: a fresh account's key signs (create), deposit needs no extra signer, transient errors are exactly 106/122/126", async () => {
    const { Keypair } = await import("@solana/web3.js");
    const owner = Keypair.generate().publicKey;
    const create = await adapter.planCreateAccount({ owner });
    expect(create.signers).toHaveLength(1);
    expect(create.created!.equals(create.signers[0].publicKey)).toBe(true);
    const dep = await adapter.planDeposit({ owner, account: create.created!, sourceToken: await adapter.quoteTokenAccount(owner), amount: 1_000_000n });
    expect(dep.signers).toHaveLength(0);
    expect([106, 122, 126, 107, 501, null].map((c) => adapter.isTransientError(c))).toEqual([true, true, true, false, false, false]);
  });
  it("explainError decodes by the program that raised it: the same number means different things in the Core and the maker", () => {
    const line = (program: string) => adapter.explainError({ message: "tx failed", logs: [`Program ${program} invoke [1]`, `Program ${program} failed: custom program error: 0xc8`] });
    const maker = line(deployment.programs.propAmm.toBase58());
    expect(maker).toBe(explainLeanError({ [deployment.programs.propAmm.toBase58()]: "matcher" }, [`Program ${deployment.programs.propAmm.toBase58()} invoke [1]`, `Program ${deployment.programs.propAmm.toBase58()} failed: custom program error: 0xc8`]).line);
    expect(line(deployment.programs.percolator.toBase58())).not.toBe(maker);
  });
});
