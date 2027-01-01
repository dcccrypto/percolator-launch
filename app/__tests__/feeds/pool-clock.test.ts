// @vitest-environment node
/** From when a pool's own program lets a swap through, by the chain's clock, as the price servers read it (percolator-oracle-keeper src/lean/price/pools.ts): what this app then counts and prices. */
import { beforeEach, describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { collectFacts, resetCollectCache, SLICE, UpstreamError, type Account } from "@/lib/feeds/collect";
import { verified, type PairSeen } from "@/lib/feeds/page-pool";
import { PageReader } from "@/lib/feeds/page-read";
import { judge, RULES } from "@/lib/feeds/rules";
import { SOL_MINT, SOL_USD_LEG, USDC_MINT } from "@/lib/feeds/user-policy";
import { searchTokens } from "@/lib/feeds/tokens";
import { World, NOW, key, poolData, programOf, put128 } from "./world";

const CLOCK = "SysvarC1ock11111111111111111111111111111111", T = BigInt(NOW / 1000), SLOT = 400_000_000n;
const clock = (unix = T, slot = SLOT): Account => { const d = Buffer.alloc(40); d.writeBigUInt64LE(slot, 0); d.writeBigInt64LE(unix, 32); return { owner: "Sysvar1111111111111111111111111111111111111", data: d }; };
const oracleKey = (pool: string): string => PublicKey.findProgramAddressSync([Buffer.from("oracle"), new PublicKey(pool).toBuffer()], new PublicKey(programOf("wp")))[0].toBase58();
const oracle = (pool: string, from: bigint): Account => { const d = Buffer.alloc(254); Buffer.from([139, 194, 131, 179, 140, 179, 229, 244]).copy(d); new PublicKey(pool).toBuffer().copy(d, 8); d.writeBigUInt64LE(from, 40); return { owner: programOf("wp"), data: d }; };

/** `now`: the chain's clock in the unit of the pool's field. `first`: the first value of the field at which a swap is still refused */
const KINDS: { what: string; dex: string; now: bigint; first: bigint; set(d: Buffer, t: bigint): void }[] = [
  { what: "Raydium CPMM", dex: "rc", now: T, first: T + 1n, set: (d, t) => { d.writeBigUInt64LE(t, 373); } },
  { what: "Raydium CLMM", dex: "rl", now: T, first: T, set: (d, t) => { d.writeBigUInt64LE(t, 1080); } },
  { what: "Meteora DAMM v2, by time", dex: "m2", now: T, first: T + 1n, set: (d, t) => { d.writeBigUInt64LE(t, 472); d[480] = 1; } },
  { what: "Meteora DAMM v2, by slot", dex: "m2", now: SLOT, first: SLOT + 1n, set: (d, t) => { d.writeBigUInt64LE(t, 472); d[480] = 0; } },
  { what: "Orca with an adaptive fee", dex: "wp", now: T, first: T + 1n, set: () => {} },
];
/** a world with one token and one pool of this kind, its field at `t` */
function made(k: (typeof KINDS)[number], t: bigint) {
  const w = new World(), mint = key(), pool = key(), data = poolData(k.dex, mint, SOL_MINT);
  k.set(data, t); if (k.dex === "wp") { data.writeUInt16LE(64, 41); data.writeUInt16LE(1030, 43); }
  w.add({ mint, pools: [{ dex: k.dex, liq: 900_000, address: pool, account: { owner: programOf(k.dex), data } }] });
  w.accounts.set(CLOCK, clock()); if (k.dex === "wp") w.accounts.set(oracleKey(pool), oracle(pool, t));
  const read = () => new Map<string, Account | null>([pool, CLOCK, oracleKey(pool)].map((x) => { const a = w.accounts.get(x); return [x, a ? { owner: a.owner, data: a.data.subarray(0, SLICE) } : null]; }));
  const seen: PairSeen = { pool, quote: "SOL", quoteUsd: 100, liquidityUsd: 900_000, priceUsd: 0.01, quoteSideUsd: 450_000, tradesH1: 10, volumeH1: 1_000 };
  return { w, mint, pool, read, seen };
}

beforeEach(() => resetCollectCache());

describe.each(KINDS)("$what", (k) => {
  it.each([["at the first refused value", 0n], ["an hour of it later", 3_600n], ["far off", 1n << 60n]])("the pool is not counted and gives the page nothing: %s", async (_, later) => {
    const { w, mint, read, seen } = made(k, k.first + later), [f] = await collectFacts([mint], w.fetch);
    expect(f!.pools).toEqual([]); expect(judge(f!, RULES.devnet, NOW).status).toBe("refused");
    expect(verified(mint, [seen], read())).toEqual([]);
  });
  it("one step before it, the pool is counted and can be the page's", async () => {
    const { w, mint, pool, read, seen } = made(k, k.first - 1n), [f] = await collectFacts([mint], w.fetch);
    expect(f!.pools.map((p) => p.pool)).toEqual([pool]);
    expect(verified(mint, [seen], read()).map((p) => p.pool)).toEqual([pool]);
  });
  it("without the chain's clock nothing is said: the check answers that it cannot, the page leaves the pool out", async () => {
    for (const bad of [null, { ...clock(), owner: key() }, { ...clock(), data: Buffer.alloc(39) }]) {
      const { w, mint, read, seen } = made(k, k.first - 1n); resetCollectCache();
      if (bad) w.accounts.set(CLOCK, bad); else w.accounts.delete(CLOCK);
      await expect(collectFacts([mint], w.fetch)).rejects.toThrow(UpstreamError);
      expect(verified(mint, [seen], read())).toEqual([]);
    }
  });
});

it("a search says of that one token that it could not be checked, and still answers for the others", async () => {
  const k = KINDS[0]!, { w, mint } = made(k, k.first - 1n), other = w.add({}).mint; w.accounts.delete(CLOCK);
  const [a, b] = await collectFacts([mint, other], w.fetch, [], true);
  expect([a!.unchecked, a!.pools.length, b!.unchecked, b!.pools.length > 0]).toEqual([true, 0, false, true]);
});

it("a search whose read of the oracles fails says so of the tokens that have one, and still answers for the others", async () => {
  const k = KINDS[4]!, { w, mint, pool } = made(k, 0n), other = w.add({}).mint;
  const f = (async (u: string, i?: RequestInit) => (String(i?.body ?? "").includes(oracleKey(pool)) ? new Response("busy", { status: 429 }) : w.fetch(u, i))) as typeof fetch;
  const [a, b] = await collectFacts([mint, other], f, [], true);
  expect([a!.unchecked, a!.pools.length, b!.unchecked, b!.pools.length > 0]).toEqual([true, 0, false, true]);
  resetCollectCache();
  await expect(collectFacts([mint], f)).rejects.toThrow(UpstreamError);
});

it("a search gives no pool sum, not $0, for a token whose only pool it could not read", async () => {
  const k = KINDS[4]!, { w, mint, pool } = made(k, 0n);
  for (const status of [429, 500]) {
    resetCollectCache();
    const f = (async (u: string, i?: RequestInit) => (String(i?.body ?? "").includes(oracleKey(pool)) ? new Response("no", { status }) : w.fetch(u, i))) as typeof fetch;
    const [t] = await searchTokens(mint, RULES.devnet, f, NOW);
    expect([t!.liquidityUsd, t!.check.status], String(status)).toEqual([null, "refused"]);
  }
  resetCollectCache();
  expect((await searchTokens(mint, RULES.devnet, w.fetch, NOW))[0]!.liquidityUsd).toBe(900_000);
});

it("Orca with an adaptive fee: an oracle account that is not the pool's is no answer", async () => {
  const k = KINDS[4]!;
  for (const spoil of [(o: Account) => null, (o: Account) => ({ ...o, owner: key() }), (o: Account) => ({ ...o, data: o.data.subarray(0, 47) }), (o: Account) => oracle(key(), 0n), (o: Account) => { o.data[0]! ^= 1; return o; }]) {
    const { w, mint, pool, read, seen } = made(k, 0n); resetCollectCache();
    const bad = spoil(oracle(pool, 0n)); if (bad) w.accounts.set(oracleKey(pool), bad); else w.accounts.delete(oracleKey(pool));
    await expect(collectFacts([mint], w.fetch)).rejects.toThrow(UpstreamError);
    expect(verified(mint, [seen], read())).toEqual([]);
  }
});

it("pools without such a field are counted without the chain's clock", async () => {
  for (const dex of ["wp", "r4", "ps", "md", "rc", "rl", "m2"]) {
    const w = new World(), { mint, pools } = w.add({ pools: [{ dex, liq: 900_000 }] }); resetCollectCache();
    const [f] = await collectFacts([mint], w.fetch);
    expect(f!.pools.map((p) => p.pool), dex).toEqual(pools);
  }
});

it("the page's price: none from a pool before its start, one once the chain's clock is there", async () => {
  const k = KINDS[4]!, { w, mint, pool } = made(k, T + 100n);
  const leg = poolData("wp", SOL_MINT, USDC_MINT); put128(leg, 49, 1n << 40n); put128(leg, 65, BigInt(Math.round(Math.sqrt(0.1) * 2 ** 64)));
  w.accounts.set(SOL_USD_LEG.pool, { owner: programOf("wp"), data: leg });
  const reader = () => new PageReader({ rpcUrl: "http://rpc.test", fetch: w.fetch, now: () => NOW });
  expect(await reader().price(mint)).toBeNull();
  w.accounts.set(CLOCK, clock(T + 100n)); resetCollectCache();
  expect(await reader().price(mint)).toMatchObject({ pool, dex: "wp" });
});
