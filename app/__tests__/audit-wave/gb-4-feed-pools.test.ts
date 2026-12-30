// @vitest-environment node
/**
 * gb-4, gb-5, gb-7 (review B, round 2), what the app says about a token's pools against what the price servers do with them:
 * 4: a feed keeps its first pools for good. When they are empty and the token trades elsewhere, every press woke the feed and waited three minutes for a price that cannot come.
 * 5: one stranger's pool, a little deeper than the token's own and 3 % off the price, got a good token refused.
 * 7: the app took a pool with $5,001 on a side, the servers drop one under $5,000: a small slip after paying left the feed without a price.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { collectFacts, resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, registerFeed, resetRegistrar, type Deps } from "@/lib/feeds/registrar";
import { judge, RULES, SERVERS_SIDE_USD } from "@/lib/feeds/rules";
import { Chain, HOUR, NOW, World, type PoolSpec } from "../feeds/world";

let w: World, c: Chain, t = NOW;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); resetCollectCache(); resetFeedLog(); resetRegistrar(); w = new World(); c = new Chain(); t = NOW; c.now = () => t; });
const deps = (): Deps => ({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => t });
const ask = (mint: string, quote = false) => registerFeed(deps(), mint, "1.1.1.1", quote);
const verdict = async (pools: PoolSpec[]) => { const { mint, pools: at } = w.add({ pools }), [f] = await collectFacts([mint], w.fetch); return { mint, at, v: judge(f!, RULES.devnet, NOW) }; };
type Pair = { pairAddress: string; liquidity: { usd: number; base: number; quote: number } };
/** what is in a pool now, as a part of what was */
const change = (mint: string, pool: string, part: number) => { const p = (w.pairs.get(mint) as Pair[]).find((x) => x.pairAddress === pool)!; p.liquidity = { usd: p.liquidity.usd * part, base: p.liquidity.base * part, quote: p.liquidity.quote * part }; resetCollectCache(); };
const account = (mint: string) => c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data;

describe("4: a feed whose pools are empty", () => {
  const made = async () => {
    // the third pool is under a quarter of the deepest: the feed does not list it
    const { mint, pools } = w.add({ pools: [{ dex: "ps", liq: 16_000 }, { dex: "rc", liq: 70_000, ageH: 30 }, { dex: "r4", liq: 65_000, ageH: 30 }] }); c.fund(mint);
    expect((await ask(mint)).status).toBe("created"); return { mint, own: pools[0]!, theirs: pools.slice(1) };
  };
  const WHY = { status: "refused", reasons: [expect.stringMatching(/^Too many of the pools this token's price is read from hold less than \$5,000 on a side now, so one person could move the price\.$/)] };
  it.each(["emptied", "gone from every list"])("%s: said at once, in the quote and the press, and nothing is sent", async (how) => {
    const { mint, own, theirs } = await made(), n = c.sent.length;
    if (how === "emptied") theirs.forEach((p) => change(mint, p, 0.01)); else { w.pairs.set(mint, (w.pairs.get(mint) as Pair[]).filter((p) => p.pairAddress === own)); resetCollectCache(); }
    t += 24 * HOUR; c.slot += 200_000; expect(await ask(mint, true)).toMatchObject(WHY); expect(await ask(mint)).toMatchObject(WHY); expect(c.sent).toHaveLength(n);
  });
  it("one of the two still holds enough: the two have to agree, so it is refused as well; and so is a feed that runs", async () => {
    const { mint, theirs } = await made(); change(mint, theirs[0]!, 0.01); t += 24 * HOUR; c.slot += 200_000; const n = c.sent.length; expect(await ask(mint)).toMatchObject(WHY);
    account(mint).writeBigUInt64LE(BigInt(c.slot), 24); expect(await ask(mint)).toMatchObject(WHY); expect(await ask(mint, true)).toMatchObject(WHY); expect(c.sent).toHaveLength(n);
    change(mint, theirs[0]!, 100); expect((await ask(mint)).status).toBe("ready");
  });
});

describe("5: a deeper pool that is off the price", () => {
  const own: PoolSpec[] = [{ dex: "ps", liq: 60_000 }, { dex: "rc", liq: 50_000 }], off = (liq: number, by = 1.03): PoolSpec => ({ dex: "m2", quote: "USDC", liq, price: 0.01 * by, ageH: 1 });
  it.each([1.03, 1.05, 0.97, 3])("the token's two pools hold more together: it passes, on its own two pools (%s of the price)", async (by) => {
    const { v, at } = await verdict([...own, off(62_000, by)]); expect(v.status).toBe("ok"); expect(v.pools.map((p) => p.pool)).toEqual(at.slice(0, 2)); expect(v.liquidityUsd).toBe(110_000);
  });
  it("never a price that has less behind it than what disagrees with it", async () => {
    expect((await verdict([...own, off(110_000)])).v.reasons[0]).toMatch(/pools show different prices: the largest is .* away from the others/); // as much as both
    expect((await verdict([...own, off(62_000), off(62_000)])).v.status).toBe("refused"); // two that are off, together
    expect((await verdict([own[0]!, off(62_000)])).v.status).toBe("refused"); // one pool alone
    expect((await verdict([own[0]!, { dex: "rc", liq: 14_000 }, off(62_000)])).v.status).toBe("refused"); // a second one too small to be a source
    expect((await verdict([{ ...own[0]!, price: 0.01 * 1.015 }, { ...own[1]!, price: 0.01 * 0.985 }, off(62_000, 1.05)])).v.status).toBe("refused"); // two that disagree with each other and a deeper one on neither: one of them holds less than the other two
  });
});

describe("7: room above what the servers need", () => {
  const side = (usd: number): PoolSpec => ({ dex: "ps", liq: 60_000, quoteUsd: usd, tokenUsd: usd }), others: PoolSpec[] = [];
  it("a new feed is made only from pools that can lose 9 % of a side and still have a price", async () => {
    const at = async (usd: number) => (await verdict([side(usd), side(usd), side(usd), ...others])).v;
    expect((await at(5_499)).reasons[0]).toMatch(/at least \$5,500 on each side/); expect((await at(5_500)).status).toBe("ok"); expect(5_500 * 0.91).toBeGreaterThan(SERVERS_SIDE_USD);
  });
  it("after the feed is made a small slip does not refuse a launch that has to go on", async () => {
    const { mint, pools } = w.add({ pools: [side(5_500), side(5_500), side(5_500)] }); c.fund(mint); expect((await ask(mint)).status).toBe("created");
    pools.forEach((p) => change(mint, p, 0.96)); expect((await ask(mint)).status).toBe("ready"); // $5,280
    pools.forEach((p) => change(mint, p, 0.98)); expect(await ask(mint)).toMatchObject({ status: "refused" }); // $5,174: the next slip would stop the price
  });
});

describe("F37: the token's own pools decide, Jupiter's number stops nothing", () => {
  const two: PoolSpec[] = [{ dex: "ps", liq: 60_000, price: 0.01 }, { dex: "rc", liq: 50_000, price: 0.01 }];
  const sleep = () => { t += 24 * HOUR; c.slot += 200_000; resetCollectCache(); };
  const reprice = (mint: string, pool: string, by: number) => { const p = (w.pairs.get(mint) as (Pair & { priceUsd: string; priceNative: string })[]).find((x) => x.pairAddress === pool)!; p.priceUsd = String(Number(p.priceUsd) * by); p.priceNative = String(Number(p.priceNative) * by); resetCollectCache(); };
  it.each([1.026, 0.97, 3])("with Jupiter at %s of the pools' price a feed is made, at the pools' price, and a sleeping one is woken", async (by) => {
    const { mint } = w.add({ price: 0.01 * by, pools: two }); c.fund(mint);
    expect(await ask(mint)).toMatchObject({ status: "created", priceUsd: 0.01 });
    sleep(); expect((await ask(mint)).status).toBe("woken");
  });
  it("a sleeping feed whose two pools have parted is not woken: the servers would post nothing", async () => {
    const { mint, pools } = w.add({ pools: two }); c.fund(mint); expect((await ask(mint)).status).toBe("created");
    reprice(mint, pools[1]!, 1.03); sleep(); const n = c.sent.length;
    expect(await ask(mint)).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/do not agree with its other pools, or with each other, right now/)] }); expect(c.sent).toHaveLength(n);
  });
  it("of three the servers take the middle one, so one that has parted does not keep the feed asleep", async () => {
    const { mint, pools } = w.add({ pools: [...two, { dex: "r4", liq: 45_000, price: 0.01 }] }); c.fund(mint); expect((await ask(mint)).status).toBe("created");
    reprice(mint, pools[2]!, 1.03); sleep(); expect((await ask(mint)).status).toBe("woken");
  });
});
