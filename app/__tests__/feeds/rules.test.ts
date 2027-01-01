// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { canBeEmptied, emptiedBy, judge, MAX_SPREAD_BPS, MIN_SPREAD_BPS, proposedSpreadBps, RULES, unlooked, type PoolFact, type Stays, type TokenFacts } from "@/lib/feeds/rules";
import { KEPT_STAYS as KEPT } from "@/lib/feeds/registrar";
import { byName, namedPools } from "@/lib/feeds/by-name";
import { followsOf } from "@/lib/feeds/collect";
import { SOL_MINT } from "@/lib/feeds/user-policy";
import { HOUR, NOW, key } from "./world";

// a balanced pool unless a row says otherwise: half of its depth is the quote side
const pool = (o: Partial<PoolFact> = {}): PoolFact => ({ dex: "wp", pool: key(), quote: "SOL", liquidityUsd: 150_000, quoteSideUsd: (o.liquidityUsd ?? 150_000) / 2, priceUsd: 0.01, createdAtMs: NOW - 1000 * HOUR, feeBp: 25, ...o });
const facts = (o: Partial<TokenFacts> = {}): TokenFacts => ({
  mint: key(), symbol: "TKN", name: "Token", icon: null, holders: 1, spl: { decimals: 6, mintable: false, freezable: false },
  pools: [pool()], jupPriceUsd: 0.01, firstPoolMs: null, verified: true, copycat: false, ...o,
});
const run = (o: Partial<TokenFacts> = {}, cluster: "devnet" | "mainnet" = "devnet") => judge(facts(o), RULES[cluster], NOW);
/** as if a new feed could read three pools: the choice of the third stays under test while it is switched off (mostPools) */
const three = (pools: PoolFact[]) => judge(facts({ pools }), { ...RULES.devnet, mostPools: 3 }, NOW).pools;

describe("token rules", () => {
  it("accepts a deep old token with no flags", () => {
    const v = run();
    expect(v).toMatchObject({ status: "ok", tier: "standard", flags: [], reasons: [], unitExp: -9, oiCapUsd: 200, testOnly: true });
    expect(v.pools).toHaveLength(1);
  });
  it("refuses what is not an SPL token, and the quote tokens", () => {
    expect(run({ spl: null }).reasons[0]).toMatch(/not a token on Solana Mainnet\./);
    expect(run({ mint: SOL_MINT }).status).toBe("refused");
    expect(run({ spl: { decimals: 13, mintable: false, freezable: false } }).status).toBe("refused");
  });
  it("refuses a token with no supported pool", () => {
    expect(run({ pools: [] }).reasons[0]).toMatch(/no pool to read its price from.*SOL, USDC or USDT/);
  });
  it("liquidity: $25,000 is the floor, $100,000 makes it standard, summed over pools", () => {
    const at = (l: number) => run({ pools: [pool({ liquidityUsd: l })] });
    expect(at(24_999)).toMatchObject({ status: "refused", tier: null });
    expect(at(8_200).reasons[0]).toBe("This token's pools hold only $8,200. A market needs at least $25,000.");
    expect(at(25_000)).toMatchObject({ status: "ok", tier: "thin" });
    expect(at(99_999).tier).toBe("thin");
    expect(at(100_000).tier).toBe("standard");
    expect(run({ pools: [pool({ liquidityUsd: 13_000 }), pool({ liquidityUsd: 12_000 })] }).status).toBe("ok");
  });
  it("age: under 24 h refused, under 7 d flagged new, unknown refused", () => {
    const at = (h: number) => run({ pools: [pool({ createdAtMs: NOW - h * HOUR })] });
    expect(at(23.9).reasons[0]).toMatch(/23 hours old.*at least 24 hours/);
    // when it is old enough is said with it
    expect(at(1.2).reasons[0]).toBe("This token is too new. Its oldest pool is 1 hour old; a market needs at least 24 hours, so it is old enough in about 23 h.");
    expect(at(23.9).reasons[0]).toContain("so it is old enough in less than an hour.");
    expect(at(24)).toMatchObject({ status: "ok", flags: ["new"] });
    expect(at(167.9).flags).toContain("new");
    expect(at(168).flags).not.toContain("new");
    expect(run({ pools: [pool({ createdAtMs: null })] }).reasons[0]).toMatch(/could not be read/);
    expect(run({ pools: [pool({ createdAtMs: null })], firstPoolMs: NOW - 100 * HOUR }).status).toBe("ok");
    // a launch curve's date does not stand in for the age of the pools the price is read from
    expect(run({ pools: [pool({ createdAtMs: NOW - HOUR })], firstPoolMs: NOW - 100 * HOUR }).status).toBe("refused");
  });
  // F37 (David, 26 Dec: "the deepest pool and Jupiter disagree on the price by 2.6%" on many tokens): the token's own pools decide, as for the price servers
  it("price: Jupiter's number stops nothing and changes nothing", () => {
    const at = (jupPriceUsd: number | null) => run({ jupPriceUsd, pools: [pool({ pool: "one" })] });
    expect(at(0.01)).toMatchObject({ status: "ok", reasons: [], liquidityUsd: 150_000 });
    for (const jup of [null, 0.01 * 1.026, 0.01 / 1.026, 0.02, 3e-9]) expect(at(jup)).toEqual(at(0.01));
  });
  it("price: of two pools that disagree the deeper one is read; the other is left out and counts for nothing, whatever Jupiter says", () => {
    for (const jupPriceUsd of [0.01, 0.013]) {
      const v = run({ jupPriceUsd, pools: [pool({ pool: "deep" }), pool({ pool: "pushed", dex: "m2", liquidityUsd: 90_000, priceUsd: 0.013 })] });
      expect(v).toMatchObject({ status: "ok", liquidityUsd: 150_000 }); expect(v.pools.map((p) => p.pool)).toEqual(["deep"]);
    }
  });
  it("price: two pools that agree and hold more together than a deeper one that does not: theirs is read", () => {
    const v = run({ jupPriceUsd: 0.013, pools: [pool({ pool: "pushed", liquidityUsd: 100_000, priceUsd: 0.013 }), pool({ pool: "a", liquidityUsd: 80_000 }), pool({ pool: "b", dex: "m2", liquidityUsd: 70_000 })] });
    expect(v).toMatchObject({ status: "ok", liquidityUsd: 150_000 }); expect(v.pools.map((p) => p.pool)).toEqual(["a", "b"]);
  });
  it("price: a deeper pool that is off, with as much behind it as a market would read: refused, in the pools' own words", () => {
    const young = pool({ pool: "young", liquidityUsd: 160_000, priceUsd: 0.0103, createdAtMs: NOW - HOUR });
    const v = run({ jupPriceUsd: 0.0103, pools: [young, pool({ pool: "old" })] });
    expect(v.reasons).toEqual([expect.stringMatching(/^This token's pools show different prices: the largest is 3\.0% away from the others\. They have to be within 2%/)]);
    expect(v.reasons[0]).not.toMatch(/Jupiter/);
  });
  it("unit: the smallest that keeps 100,000 atoms; too cheap or too dear refused", () => {
    const at = (p: number) => run({ jupPriceUsd: p, pools: [pool({ priceUsd: p })] });
    expect(at(0.1).unitExp).toBe(-6);
    expect(at(2e-6).unitExp).toBe(-12);
    expect(at(1e-8).unitExp).toBe(-12);
    expect(at(9e-9).reasons[0]).toMatch(/too small/);
    expect(at(2_000_000).reasons[0]).toMatch(/too high for a market/);
  });
  it("the token's side too: the price servers drop a pool with less than $5,000 on either side, so one under $5,500 is no source here", () => {
    const good = pool({ liquidityUsd: 60_000, quoteSideUsd: 30_000, tokenSideUsd: 30_000 }), empty = pool({ dex: "rc", quote: "USDC", liquidityUsd: 40_000, quoteSideUsd: 36_000, tokenSideUsd: 5_499 });
    expect(run({ pools: [good, empty] }).pools.map((p) => p.pool)).toEqual([good.pool]);
    expect(run({ pools: [good, { ...empty, tokenSideUsd: 7_600 }] }).pools).toHaveLength(2);
    expect(run({ pools: [{ ...empty, liquidityUsd: 400_000 }] }).reasons[0]).toMatch(/at least \$5,500 on each side/);
  });
  it("quote side: pools under $5,500 are not used, and a token with only those is refused", () => {
    expect(run({ pools: [pool({ quoteSideUsd: 5_499 })] }).reasons[0]).toMatch(/at least \$5,500/);
    expect(run({ pools: [1, 2, 3].map(() => pool({ quoteSideUsd: 5_500 })) }).status).toBe("ok"); // $11,000 counts from each
  });
  it("lists pools deepest first, preferring another dex", () => {
    const [a, b, c] = [pool({ liquidityUsd: 90_000 }), pool({ liquidityUsd: 80_000 }), pool({ liquidityUsd: 40_000, dex: "m2" })];
    expect(three([c, b, a])).toEqual([a, c, b]); expect(run({ pools: [c, b, a] }).pools).toEqual([a, c]);
    expect(run({ pools: [b, a] }).pools).toEqual([a, b]);
  });
  it("flags, sorted", () => {
    const v = run({ verified: false, copycat: true, spl: { decimals: 6, mintable: true, freezable: true }, pools: [pool({ createdAtMs: NOW - 48 * HOUR })] });
    expect(v.flags).toEqual(["copycat", "freezable", "mintable", "new", "unverified"]);
  });
  it("a key that prints or freezes: allowed on a verified token only", () => {
    const key = (o: object, verified: boolean) => run({ verified, spl: { decimals: 6, mintable: false, freezable: false, ...o } });
    expect(key({ mintable: true }, false).reasons).toEqual([expect.stringMatching(/make more of this token/)]);
    expect(key({ freezable: true }, false).reasons).toEqual([expect.stringMatching(/freeze anybody's tokens/)]);
    expect(key({ mintable: true, freezable: true }, true)).toMatchObject({ status: "ok", flags: ["freezable", "mintable"] });
  });
  it("spread offered first: 1 % ordinary; 2 % for a token under 7 days old, a day whose high is over 60 % above its low, or when either is not known", () => {
    const at = (age: number | null, swing: number | null) => proposedSpreadBps(age, swing, 7 * 24);
    expect([at(1000, 0.05), at(168, 0.6), at(168, 0)]).toEqual([100, 100, 100]);
    expect([at(167, 0.05), at(1000, 0.61), at(null, 0.05), at(1000, null), at(2, 5)]).toEqual([200, 200, 200, 200, 200]);
    for (const age of [null, 0, 48, 1000]) for (const swing of [null, 0, 0.6, 3]) { expect(at(age, swing)).toBeGreaterThanOrEqual(MIN_SPREAD_BPS); expect(at(age, swing)).toBeLessThanOrEqual(MAX_SPREAD_BPS); }
  });
});

describe("only money on the other side of a pool counts", () => {
  it("a pool filled with the token itself passes no floor and raises no tier or cap", () => {
    const own = run({ pools: [pool({ liquidityUsd: 400_000, quoteSideUsd: 5_500 })] });
    expect(own).toMatchObject({ status: "refused", tier: null, liquidityUsd: 11_000 });
    expect(own.reasons[0]).toMatch(/^Only \$11,000 of the \$[\d,]+ in this token's pools counts: what is there on both sides, near the price\. A market needs at least/);
    expect(run({ pools: [pool({ liquidityUsd: 1_000_000, quoteSideUsd: 30_000 })] })).toMatchObject({ status: "ok", tier: "thin", liquidityUsd: 60_000, oiCapUsd: 200 });
  });
  it("a stranger's one-sided pool at an absurd price does not refuse a good token", () => {
    const good = pool();
    const v = run({ pools: [good, pool({ liquidityUsd: 9e9, quoteSideUsd: 0, priceUsd: 1e6 }), pool({ liquidityUsd: 9e9, quoteSideUsd: 6_000, priceUsd: 1e6 })] });
    expect(v).toMatchObject({ status: "ok", pools: [good] });
  });
  it("a pool off the price or without a quote side counts for nothing", () => {
    expect(run({ pools: [pool({ liquidityUsd: 20_000 }), pool({ liquidityUsd: 15_000, priceUsd: 0.02 })] }).status).toBe("refused");
    expect(run({ pools: [pool({ liquidityUsd: 20_000 }), pool({ liquidityUsd: 15_000, quoteSideUsd: 5_499 })] }).status).toBe("refused");
  });
  it("a Meteora DLMM pool counts for nothing: not for the floor, the cap, the age or the price", () => {
    const md = pool({ dex: "md", liquidityUsd: 900_000, quoteSideUsd: 450_000, createdAtMs: NOW - 5_000 * HOUR }), main = pool({ liquidityUsd: 30_000 });
    const one = run({ pools: [md] });
    expect(one).toMatchObject({ status: "refused", tier: null, liquidityUsd: 0, oiCapUsd: 0, pools: [] }); expect(one.reasons).toEqual([expect.stringMatching(/only has Meteora DLMM pools/)]);
    expect(run({ pools: [md, main] })).toEqual(run({ pools: [main] }));
    expect(run({ pools: [md, pool({ liquidityUsd: 8_200 })] }).reasons[0]).toMatch(/hold only \$8,200\. .*DLMM pools do not count yet\.$/);
    expect(run({ pools: [md, pool({ createdAtMs: NOW - HOUR })] })).toMatchObject({ status: "refused", ageHours: 1 });
  });
  it("a pool younger than a day is no source beside older ones, however deep, and counts for nothing (pack B 4)", () => {
    const main = pool({ liquidityUsd: 60_000, dex: "rc" }), also = pool({ liquidityUsd: 50_000, dex: "rc" });
    for (const [mine, depth] of [[[main], 60_000], [[main, also], 110_000]] as const) for (const liquidityUsd of [15_500, 900_000]) {
      const strange = pool({ liquidityUsd, dex: "ps", createdAtMs: NOW - HOUR / 60 }), v = run({ pools: [...mine, strange] });
      expect(v.status).toBe("ok"); expect(v.pools.map((p) => p.pool)).toEqual(mine.map((p) => p.pool)); expect(v.liquidityUsd).toBe(depth);
      expect(run({ pools: [...mine, { ...strange, createdAtMs: NOW - 8 * 24 * HOUR }] }).pools.map((p) => p.pool)).toContain(strange.pool);
      // a day old, beside pools that are weeks old: only as the deepest one of all
      expect(run({ pools: [...mine, { ...strange, createdAtMs: NOW - 25 * HOUR }] }).pools.some((p) => p.pool === strange.pool)).toBe(liquidityUsd === 900_000);
    }
    // it does not lift a token over the floor either
    expect(run({ pools: [pool({ liquidityUsd: 15_000 }), pool({ liquidityUsd: 900_000, createdAtMs: NOW - HOUR })] }).status).toBe("refused");
  });
  it("a pool under $5,500 on its quote side is not picked, whatever its share", () => {
    const main = pool({ liquidityUsd: 35_000 });
    expect(run({ pools: [main, pool({ dex: "m2", liquidityUsd: 100_000, quoteSideUsd: 5_499 })] })).toMatchObject({ pools: [main], liquidityUsd: 35_000 });
  });
  it("age comes from the pools picked, not from a $1 pool", () => {
    const v = run({ pools: [pool({ liquidityUsd: 60_000, createdAtMs: NOW - HOUR }), pool({ liquidityUsd: 1, createdAtMs: NOW - 25 * HOUR, dex: "rc" })] });
    expect(v).toMatchObject({ status: "refused", ageHours: 1 });
  });
});

describe("the second pool", () => {
  it("is taken only with at least a quarter of the first one's depth; another dex is still preferred", () => {
    const first = pool({ liquidityUsd: 90_000 }), same = pool({ liquidityUsd: 70_000 });
    const other = (l: number) => pool({ liquidityUsd: l, dex: "m2" });
    expect(run({ pools: [first, other(22_499)] }).pools).toEqual([first]);
    expect(run({ pools: [first, same, other(10_000)] }).pools).toEqual([first, same]);
    const m2 = other(30_000);
    expect(three([first, same, m2])).toEqual([first, m2, same]); expect(run({ pools: [first, same, m2] }).pools).toEqual([first, m2]);
  });
});

describe("two pools must agree with each other, not only with Jupiter", () => {
  const at = (off: number, o: Partial<PoolFact> = {}) => pool({ priceUsd: 0.01 * (1 + off), ...o });
  it.each([[0.015, -0.015, 1], [0.0101, -0.0101, 1], [0.009, -0.009, 2], [0.02, 0.001, 2]])("%f and %f off: %i used", (a, b, n) => {
    const v = run({ pools: [at(a, { liquidityUsd: 90_000 }), at(b, { dex: "m2", liquidityUsd: 80_000 })] });
    expect(v.status).toBe("ok");
    expect(v.pools).toHaveLength(n);
  });
  it("another pool that agrees is taken instead", () => {
    const v = run({ pools: [at(0.015, { liquidityUsd: 90_000 }), at(-0.015, { dex: "m2", pool: "far", liquidityUsd: 80_000 }), at(0.01, { dex: "rl", pool: "near", liquidityUsd: 70_000 })] });
    expect(v.pools.map((p) => p.pool)).toContain("near");
    expect(v.pools.map((p) => p.pool)).not.toContain("far");
  });
});

/** markets are for tokens without a big-exchange feed (LONGTAIL-LAUNCH.md). Tags, tickers and prices as Jupiter gave them on 25 Dec 2026 */
describe("wrapped and staked big coins, and dollars", () => {
  const of = (symbol: string, priceUsd: number | null, tags: string[], verified = true) => followsOf({ symbol, priceUsd, tags, verified });
  it("are known by Jupiter's tags, or by ticker and price together on a verified token", () => {
    expect(of("cbBTC", 49_713, ["moonshot-verified", "verified", "community"])).toBe("Bitcoin");
    expect(of("WBTC", 49_759, ["major", "strict", "verified"])).toBe("Bitcoin"); expect(of("TBTC", 49_548, ["verified", "community", "strict"])).toBe("Bitcoin");
    expect(of("ETH", 1_578, ["strict", "verified", "major"])).toBe("Ether"); expect(of("JitoSOL", 81, ["lst", "verified"])).toBe("SOL"); expect(of("PYUSD", 1, ["stable", "verified"])).toBe("a dollar");
    expect(of("BNB", 600, ["major", "verified"])).toBe("a big coin");
  });
  it("a joke token with such a name, an unverified one, and a normal token are not", () => {
    expect(of("DOGEBTC", 0.004, ["verified", "meme"])).toBeNull(); expect(of("cbBTC", 49_713, [], false)).toBeNull(); expect(of("ETH", null, ["verified"])).toBeNull();
    expect(of("Fartcoin", 0.0677, ["launchpad", "moonshot-verified", "verified", "meme", "community"])).toBeNull();
  });
  it("get one friendly sentence, however deep their pools are", () => {
    const v = run({ symbol: "cbBTC", follows: "Bitcoin", pools: [pool({ liquidityUsd: 90_000_000 })] });
    expect(v).toMatchObject({ status: "refused", tier: null, reasons: ["cbBTC follows the price of Bitcoin. Markets here are for tokens with a price of their own."] });
    expect(run({ symbol: "PYUSD", follows: "a dollar" }).reasons).toEqual(["PYUSD always stays near one dollar, so there is nothing to trade."]);
    expect(run({ follows: null }).status).toBe("ok");
  });
});

// Khubair, 27 Dec: "no token whose price pool somebody can empty", and "I don't want to refuse big names like JUP and PYTH". The numbers are of mainnet, that evening
describe("a pool that its owners can empty is no source", () => {
  const owned = (one: number, three: number, o: Partial<PoolFact> = {}) => pool({ stays: { one, three }, ...o });
  it("in: burnt liquidity and pools of many owners. Out: one owner, or three", () => {
    for (const [name, one, three] of [["Fartcoin", 0.998, 0.997], ["JUP", 0.73, 0.5], ["PYTH", 0.69, 0.4], ["ZEC", 0.7, 0.37], ["Bonk", 0.64, 0.23], ["the line itself", 0.5, 0.2]] as const) expect([name, run({ pools: [owned(one, three)] }).status]).toEqual([name, "ok"]);
    for (const [name, one, three] of [["BIRB", 0, 0], ["PENGU", 0.07, 0.02], ["SPDR", 0.458, 0.458], ["SPX, three with a third each", 0.667, 0.01], ["LIT", 0.58, 0.1], ["just under", 0.499, 0.4], ["just under", 0.6, 0.199]] as const) expect([name, run({ pools: [owned(one, three)] }).status]).toEqual([name, "refused"]);
  });
  it("says it with the numbers, and never shows one that would pass", () => {
    expect(run({ pools: [owned(0.4999, 0.4)] }).reasons).toEqual(["One owner has most of the pool that this token's price comes from: if they take their money out, 49% of it stays. A market needs at least 50% to stay, or they could stop its price, or push it."]);
    expect(run({ pools: [owned(0.58, 0.1)] }).reasons).toEqual(["Three owners have most of the pool that this token's price comes from: if they take their money out, 10% of it stays. A market needs at least 20% to stay, or they could stop its price, or push it."]);
    expect(run({ pools: [owned(0.6, 0.5, { liquidityUsd: 40_000 })] }).reasons).toEqual(["If its largest owner takes their money out, the pool that this token's price comes from holds $24,000. A market needs at least $25,000 to stay, because a thin pool lets one person move the price."]);
  });
  it("what could not be counted is said as that, and not as somebody's; where what was seen is too much already, that is the reason", () => {
    const some = (one: number, three: number, seen: Stays, o: Partial<PoolFact> = {}) => run({ pools: [pool({ stays: { one, three, seen }, ...o })] });
    expect(some(0.3, 0.25, { one: 0.8, three: 0.75 })).toMatchObject({ status: "refused", reasons: ["We could not find out who owns 50% of the pool that this token's price comes from. It may all belong to one person, who could take it out and stop the price, or push it. We cannot call this pool safe, so no market can start from it."] });
    expect(some(0.55, 0.19, { one: 0.57, three: 0.21 }).reasons[0]).toMatch(/^We could not find out who owns 2% of/); expect(some(0.6, 0.5, { one: 0.95, three: 0.9 }, { liquidityUsd: 40_000 }).reasons[0]).toMatch(/^We could not find out who owns 35% of/);
    expect(some(0.1, 0.05, { one: 0.4, three: 0.35 }).reasons[0]).toMatch(/^One owner has most of the pool .* 40% of it stays/); expect(some(0.6, 0.4, { one: 0.61, three: 0.41 }).status).toBe("ok");
  });
  it("whose owners have to be known before a yes: the pools it reads, then the rest that the floor and the tier rest on, and no more", () => {
    const at = (liq: number[], known: number) => { const f = facts({ pools: liq.map((liquidityUsd, i) => pool({ pool: `p${i}`, dex: i % 2 ? "m2" : "wp", liquidityUsd, ...(i < known ? { stays: { one: 0.95, three: 0.9 } } : {}) })) }), v = judge(f, RULES.devnet, NOW); return [v.tier, unlooked(v, RULES.devnet).map((p) => p.pool)]; };
    expect(at([45_000, 40_000, 39_000], 0)).toEqual(["standard", ["p0", "p1"]]); expect(at([45_000, 40_000, 39_000], 2)).toEqual(["standard", ["p2"]]); expect(at([45_000, 40_000, 39_000], 3)).toEqual(["standard", []]);
    expect(at([30_000, 25_000, 24_000], 2)).toEqual(["thin", []]); expect(at([12_000, 11_900, 11_800], 2)).toEqual(["thin", ["p2"]]);
  });
  it("the floor without the largest owner: not for a pool that has none to speak of", () => {
    expect(run({ pools: [owned(0.6, 0.5, { liquidityUsd: 42_000 })] }).status).toBe("ok");
    expect(run({ pools: [owned(1, 1, { liquidityUsd: 13_000 }), owned(0.99, 0.98, { liquidityUsd: 12_500 })] }).status).toBe("ok");
  });
  it("the floor is of the money that stays, where that is another part than that of the liquidity; the lines stay what they are", () => {
    const money = (one: number, m: number, seen?: Stays) => run({ pools: [pool({ liquidityUsd: 42_000, stays: { one, three: 0.5, money: m, ...(seen ? { seen } : {}) } })] });
    expect(money(0.8, 0.5).reasons).toEqual(["If its largest owner takes their money out, the pool that this token's price comes from holds $21,000. A market needs at least $25,000 to stay, because a thin pool lets one person move the price."]);
    expect(money(0.55, 0.7).status).toBe("ok"); expect(money(0.95, 0.5).status, "no owner of the liquidity to speak of, but of the money").toBe("refused"); expect(money(0.95, 0.95).status).toBe("ok"); expect(money(0.49, 0.9).reasons[0]).toMatch(/^One owner has most of the pool .* 49% of it stays/);
    expect(money(0.8, 0.3, { one: 0.85, three: 0.6, money: 0.75 }).reasons[0]).toMatch(/^We could not find out who owns 45% of/);
    // round 7, O6: the lines go by the liquidity alone, however little of the money stays; and the dollars that are said are those that were seen to stay, without what nobody was found for
    expect(run({ pools: [pool({ liquidityUsd: 900_000, stays: { one: 0.55, three: 0.25, money: 0.1 } })] }).status).toBe("ok");
    expect(money(0.8, 0.3, { one: 0.85, three: 0.6, money: 0.5 }).reasons[0]).toContain("holds $21,000.");
    // $26,000, and the other way round: somebody has a fifth of the liquidity, but only a twentieth of the money
    expect(run({ pools: [pool({ liquidityUsd: 26_000, stays: { one: 0.8, three: 0.5, money: 0.95 } })] }).reasons[0]).toContain("holds $24,700.");
  });
  it("RAY: the next pool is read when the deepest can be emptied, and only it counts for the cap", () => {
    const v = run({ pools: [owned(0.44, 0.34, { pool: "usdc", liquidityUsd: 5_600_000 }), owned(0.93, 0.82, { pool: "sol", liquidityUsd: 3_200_000 })] });
    expect(v).toMatchObject({ status: "ok", oiCapUsd: 3520, liquidityUsd: 3_200_000 }); expect(v.pools.map((p) => p.pool)).toEqual(["sol"]);
  });
  it("but a pool that can be emptied still speaks about the price: a good one off its price does not get in", () => {
    const v = run({ pools: [owned(0, 0, { pool: "deep", liquidityUsd: 900_000 }), owned(1, 1, { pool: "off", liquidityUsd: 150_000, priceUsd: 0.0105 })] }); expect(v.status).toBe("refused");
  });
  it("with too little left in the good ones the reason is the owner, not a sum nobody understands", () => expect(run({ pools: [owned(0, 0, { liquidityUsd: 900_000 }), owned(1, 1, { liquidityUsd: 12_000 })] }).reasons).toEqual([expect.stringMatching(/^One owner has most/)]));
  it("the words: the part that is not known is the one that decided, and no share is said to be under itself", () => {
    const say = (stays: Stays, cfg: { stayOne: number; stayThree: number } = RULES.devnet) => emptiedBy(pool({ stays }), cfg);
    expect(say({ one: 0.5, three: 0.1, seen: { one: 0.5, three: 0.4 } })).toMatch(/who owns 30% of/); expect(say({ one: 0.45, three: 0.1, seen: { one: 0.7, three: 0.35 } })).toMatch(/who owns 25% of/); expect(say({ one: 0.49, three: 0.39, seen: { one: 0.501, three: 0.4 } })).toMatch(/who owns 2% of/);
    expect(say({ one: 0.3329, three: 0.3 }, KEPT)).toMatch(/One owner has .* a little under 33% of it stays\. A market needs at least 33%/); expect(say({ one: 0.32, three: 0.3 }, KEPT)).toMatch(/, 32% of it stays/); expect(say({ one: 0.6, three: 0.0999 }, KEPT)).toMatch(/Three owners have .* 9% of it stays/);
  });
  it("pools let in by name: PENGU, CARDS and NEET's second pool on devnet, and none at all on mainnet, whatever is asked or set", () => {
    const entries = Object.entries(namedPools());
    expect(entries).toEqual([
      ["2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", ["FAqh648xeeaTqL7du49sztp9nfj5PjRQrfvaMccyd9cz", "9qKxzRejsV6Bp2zkefXWCbGvg61c3hHei7ShXJ4FythA"]],
      ["CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp", ["HnhpJPJgBG2KwniMTNW8cVBHvk1hFog3RC3kjnyc23tD"]],
      ["Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", ["4AnR1SU1eF2YMadkdkXoQqdf5Hc368nforDGbCiDTVw7"]],
    ]);
    for (const [mint, pools] of entries) {
      const v = (cfg = RULES.devnet) => judge(facts({ mint, pools: [owned(0.05, 0.02, { pool: pools[0], liquidityUsd: 900_000 })] }), cfg, NOW).status;
      expect(v()).toBe("ok"); expect(RULES.mainnet.byName).toBe(false); expect(v(RULES.mainnet)).toBe("refused");
      try { for (const net of ["mainnet", "mainnet-beta"]) { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", net); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", net); expect(namedPools()).toEqual({}); expect(byName(mint, pools[0]!)).toBe(false); expect(v()).toBe("refused"); expect(v({ ...RULES.mainnet, byName: true })).toBe("refused"); } } finally { vi.unstubAllEnvs(); }
    }
    expect(byName("toString", "x")).toBe(false);
  });
  it("nobody has looked yet: no word against the pool", () => { expect(canBeEmptied(pool(), RULES.devnet)).toBe(false); expect(run().status).toBe("ok"); });
});
