// @vitest-environment node
/** A side of a market may hold what the token's own pools hold and trade: fees read from the chain, the volume of the listed pools, and which pools are listed. */
import { beforeEach, describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { collectFacts, POOL_PROGRAMS, resetCollectCache } from "@/lib/feeds/collect";
import { poolFee } from "@/lib/feeds/depth";
import { capFor, judge, LEAST_MARKET_CAP_USD, RULES, SMALLEST_ORDER_USD, type PoolFact, type TokenFacts } from "@/lib/feeds/rules";
import { maxOiFor, U } from "@/lib/engine/addons/token-launch/terms";
import type { DexCode } from "@/lib/feeds/user-policy";
import { HOUR, key, NOW, programOf, World } from "./world";
import real from "./fees-real.json";

beforeEach(() => resetCollectCache());

const CODE: Record<string, DexCode> = { "raydium-amm-v4": "r4", "raydium-cpmm": "rc", "raydium-clmm": "rl", "orca-whirlpool": "wp", "meteora-damm-v2": "m2", pumpswap: "ps" };
const bytes = (n: keyof typeof real) => Buffer.from(real[n].data, "base64");
const feeOf = (n: keyof typeof real) => poolFee(CODE[real[n].dex]!, bytes(n));

describe("the fee, on real mainnet pools (the price servers' fixtures)", () => {
  it.each([["v4_wif_sol", 25], ["v4_ray_usdc", 25], ["v4_fart_sol_reversed", 25], ["deep_jto_thin", 100], ["deep_nopal", 1], ["deep_jlp", 4], ["damm2_met_usdc", 100], ["damm2_rings_sol", 200], ["deep_met", 100]] as const)("%s: %i bp", (n, bp) => expect(feeOf(n)).toBe(bp));
  it("a DAMM v2 fee that falls with time counts as its least: 100.0008 bp", () => { expect(feeOf("damm2_1win_sol")).toBeCloseTo(100.0008, 6); });
  it("PumpSwap is 25 bp", () => { expect(poolFee("ps", bytes("pumpswap_neet_sol"))).toBe(25); });
  it.each([["cpmm_jup_wsol", "raydium-cpmm", 12], ["clmm_trump_usdc", "raydium-clmm", 47], ["clmm_ray_sol", "raydium-clmm", 47], ["deep_cashcat", "raydium-clmm", 47], ["deep_pyth", "raydium-clmm", 47]] as const)("%s names a settings account of its program, which states the fee", (n, dex, at) => {
    const f = poolFee(CODE[dex]!, bytes(n)) as { config: string; read: (d: Buffer) => number | null }, program = new PublicKey(programOf(CODE[dex]!));
    const settings = Array.from({ length: 64 }, (_, i) => { const x = Buffer.alloc(2); x.writeUInt16BE(i); return PublicKey.findProgramAddressSync([Buffer.from("amm_config"), x], program)[0].toBase58(); });
    expect(settings).toContain(f.config);
    const d = Buffer.alloc(236); d.writeUInt32LE(2_500, at); expect(f.read(d)).toBe(25); expect(f.read(d.subarray(0, at + 3))).toBeNull();
  });
  it("an AMM v4 pool without a denominator has no fee to read", () => { const d = Buffer.from(bytes("v4_wif_sol")); d.writeBigUInt64LE(0n, 184); expect(poolFee("r4", d)).toBeNull(); });
});

const pool = (o: Partial<PoolFact> = {}): PoolFact => ({ dex: "wp", pool: key(), quote: "SOL", liquidityUsd: 150_000, quoteSideUsd: (o.liquidityUsd ?? 150_000) / 2, priceUsd: 0.01, createdAtMs: NOW - 1000 * HOUR, feeBp: 25, ...o });
const facts = (pools: PoolFact[]): TokenFacts => ({ mint: key(), symbol: "TKN", name: "Token", icon: null, holders: 1, spl: { decimals: 6, mintable: false, freezable: false }, pools, jupPriceUsd: 0.01, firstPoolMs: null, verified: true, copycat: false });
const run = (pools: PoolFact[], cluster: "devnet" | "mainnet" = "mainnet") => judge(facts(pools), RULES[cluster], NOW);

describe("cap a side", () => {
  it("0.11 % of the listed pools' depth, scaled by a fee under 25 bp, and 0.05 % of their day's volume, scaled the same way and at most as much as that depth part; never over $20,000", () => {
    expect(run([pool({ liquidityUsd: 200_000 })]).oiCapUsd).toBe(220);
    expect(run([pool({ liquidityUsd: 200_000, feeBp: 100 })]).oiCapUsd).toBe(220);
    expect(run([pool({ liquidityUsd: 200_000, feeBp: 5 })]).oiCapUsd).toBe(44);
    expect(run([pool({ liquidityUsd: 200_000, vol24hUsd: 1_000_000 })]).oiCapUsd).toBe(440);
    expect(run([pool({ liquidityUsd: 90_000_000 })]).oiCapUsd).toBe(20_000);
  });
  it("the lowest fee of the listed pools counts, and only their volume", () => {
    const a = pool({ liquidityUsd: 60_000, vol24hUsd: 100_000 }), b = pool({ liquidityUsd: 40_000, feeBp: 5, vol24hUsd: 20_000, dex: "m2" }), off = pool({ liquidityUsd: 90_000, priceUsd: 0.5, vol24hUsd: 9e9, feeBp: 1 });
    const v = run([a, b, { ...off, liquidityUsd: 30_000 }]);
    expect(v.pools).toEqual([a, b]); expect(v.oiCapUsd).toBe(34); // depth 0.0011 * 0.2 * 100,000 = 22; volume 0.0005 * 0.2 * 120,000 = 12, under the 22
  });
  it("devnet: at least $200, said as test only when the floor decided", () => {
    expect(run([pool({ liquidityUsd: 30_000 })], "devnet")).toMatchObject({ status: "ok", oiCapUsd: 200, testOnly: true });
    const deep = run([pool({ liquidityUsd: 2_000_000 })], "devnet");
    expect(deep.oiCapUsd).toBe(2_200); expect(deep.testOnly).toBeUndefined();
  });
  it("mainnet has no floor: a cap under the smallest order's refuses the token, in one sentence", () => {
    // the market takes nine tenths of the feed's cap in contracts (terms.ts): $6 is the least that still holds a $5 order
    expect(maxOiFor(BigInt(LEAST_MARKET_CAP_USD) * U, U)).toBeGreaterThanOrEqual(BigInt(SMALLEST_ORDER_USD) * U);
    expect(maxOiFor(BigInt(LEAST_MARKET_CAP_USD - 1) * U, U)).toBeLessThan(BigInt(SMALLEST_ORDER_USD) * U);
    const at = (liquidityUsd: number) => run([pool({ liquidityUsd, feeBp: 1 })]); // 1 bp: $4.40 for $100,000 of depth
    expect(at(140_000)).toMatchObject({ status: "ok", oiCapUsd: 6 }); expect(at(140_000).testOnly).toBeUndefined();
    expect(at(130_000)).toMatchObject({ status: "refused", oiCapUsd: 5, reasons: ["Too little of this token is held and traded in its pools: even the smallest order, $5, would be too much."] });
  });
  it("a pool whose fee cannot be read is not listed; with no other the token gets no feed", () => {
    const a = pool({ liquidityUsd: 90_000, feeBp: null }), b = pool({ liquidityUsd: 40_000, dex: "m2" });
    expect(run([a, b])).toMatchObject({ status: "ok", pools: [b], oiCapUsd: 44, liquidityUsd: 130_000 });
    expect(run([a])).toMatchObject({ status: "refused", pools: [], reasons: [expect.stringMatching(/trading fee of this token's pools could not be read/)] });
    // a feed that runs may have listed it while its fee could be read (registrar.ts works a sleeping feed's own cap out from its pools)
    expect(capFor([a, b], RULES.mainnet)).toEqual(capFor([b], RULES.mainnet)); expect(capFor([a], RULES.mainnet)).toEqual({ oiCapUsd: 0 });
  });
});

describe("which pools are listed: two must agree all the time, of three the middle one counts", () => {
  const usd = (l: number, dex: DexCode, o: Partial<PoolFact> = {}) => pool({ liquidityUsd: l, dex, ...o });
  it("one deep pool alone rather than two", () => { const a = usd(150_000, "wp"), b = usd(50_000, "m2"); expect(run([a, b]).pools).toEqual([a]); });
  it("two when the first is not deep enough to stand alone; one that is too young is not listed at all", () => {
    const a = usd(90_000, "wp"), b = usd(50_000, "m2"); expect(run([a, b]).pools).toEqual([a, b]);
    const young = usd(150_000, "wp", { createdAtMs: NOW - HOUR }); expect(run([young, b]).pools).toEqual([b]);
  });
  it("a deep pool stands alone only where its own age is known: the token's first pool says nothing of it", () => {
    const undated = (l: number, dex: DexCode) => usd(l, dex, { createdAtMs: null }), a = undated(150_000, "wp"), b = undated(50_000, "m2");
    expect(judge({ ...facts([a, b]), firstPoolMs: NOW - 900 * HOUR }, RULES.mainnet, NOW).pools).toEqual([a, b]);
  });
  // council on percolator-oracle-keeper#621, N1: with a third pool one person can bring a deep one that was left behind back to life, and set the price of the three
  it("no new feed of three pools, on either cluster: the deep one alone, or two", () => {
    const [a, b, c] = [usd(400_000, "wp"), usd(300_000, "m2"), usd(200_000, "rc")], thin = [usd(90_000, "wp"), usd(80_000, "m2"), usd(70_000, "rc")];
    for (const cfg of [RULES.devnet, RULES.mainnet]) { expect(judge(facts([a, b, c]), cfg, NOW).pools).toEqual([a]); expect(judge(facts(thin), cfg, NOW).pools).toEqual(thin.slice(0, 2)); }
  });
  it("three when there are three, another dex before the same one", () => {
    const three = (pools: PoolFact[]) => judge(facts(pools), { ...RULES.mainnet, mostPools: 3 }, NOW);
    const [a, b, c, d] = [usd(400_000, "wp"), usd(300_000, "wp"), usd(200_000, "m2"), usd(100_000, "rc")];
    expect(three([a, b, c, d]).pools).toEqual([a, c, b]); // the two beside the first hold as much as it does: whoever owns both could else set the middle price for less
    const e = usd(200_000, "rc"); expect(three([a, b, c, e]).pools).toEqual([a, c, e]);
    expect(three([a, c, d]).pools).toEqual([a]); expect(three([usd(60_000, "wp"), usd(16_000, "m2"), usd(16_000, "rc")]).pools).toHaveLength(2);
    expect(three([a, b, c]).pools).toEqual([a, c, b]);
    expect(three([a, b, usd(99_999, "m2")]).pools).toEqual([a]); // under a quarter of the first: no source
    expect(three([a, b, usd(200_000, "m2", { priceUsd: 0.0103 })]).pools).toEqual([a]);
  });
});

describe("read from the chain and from the pool list that is read anyway", () => {
  const look = async (w: World, mint: string) => (await collectFacts([mint], w.fetch))[0]!.pools;
  it.each(["wp", "rc", "r4", "rl", "ps", "m2"])("%s: its fee", async (dex) => {
    const w = new World(), { mint } = w.add({ pools: [{ dex, liq: 150_000 }] });
    expect((await look(w, mint))[0]!.feeBp).toBe(25);
  });
  it.each(["rc", "rl"])("%s: without the settings account there is no fee", async (dex) => {
    const w = new World(), { mint, pools } = w.add({ pools: [{ dex, liq: 150_000 }] }), d = w.accounts.get(pools[0]!)!.data;
    w.accounts.delete(new PublicKey(d.subarray(dex === "rc" ? 8 : 9, dex === "rc" ? 40 : 41)).toBase58());
    expect((await look(w, mint))[0]!.feeBp).toBeNull();
  });
  it("the day's volume of each pool, 0 when the list has none; DexScreener is asked once, as before", async () => {
    const w = new World(), { mint } = w.add({ pools: [{ liq: 150_000, vol24h: 70_000 }, { dex: "m2", liq: 50_000 }] });
    expect((await look(w, mint)).map((p) => p.vol24hUsd)).toEqual([70_000, 0]);
    expect(w.requests.filter((r) => r.url.includes("dexscreener"))).toHaveLength(1);
  });
  it("a token under half the floor of a new market still has its pools read for what lies near the price (a running feed is looked at with half)", async () => {
    const w = new World(), { mint, pools } = w.add({ pools: [{ liq: 14_000 }] }), d = w.accounts.get(pools[0]!)!.data;
    d.writeBigUInt64LE(1_000_000n, 49); d.writeBigUInt64LE(0n, 57); // next to nothing lies at its price
    expect((await look(w, mint))[0]!.quoteSideUsd).toBeLessThan(1);
    expect(Object.keys(POOL_PROGRAMS)).toContain(programOf("wp"));
  });
});
