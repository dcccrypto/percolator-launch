// @vitest-environment node
/** Which pool the page's price comes from, and how it is read: real pool bytes (fixtures/user-pools.json), pools as DEX Screener listed them on 26 Dec, and pools that somebody made to take the price over. */
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { pickPagePool, type PageCandidate } from "@/lib/feeds/page-pool";
import { PageReader } from "@/lib/feeds/page-read";
import { SOL_USD_LEG, SOL_MINT, USDC_MINT } from "@/lib/feeds/user-policy";
import fx from "./fixtures/user-pools.json";

const pool = (p: Partial<PageCandidate> & { pool: string }): PageCandidate => ({ dex: "rl", quote: "SOL", liquidityUsd: 1_000_000, quoteSideUsd: 500_000, priceUsd: 1.39, tradesH1: 10, volumeH1: 1_000, ...p });
// RAY on 26 Dec 01:50Z
const deep = pool({ pool: "cpmm-usdc", dex: "r4", quote: "USDC", liquidityUsd: 5_788_737, quoteSideUsd: 2_894_000, tradesH1: 40 });
const busy = pool({ pool: "clmm-sol", liquidityUsd: 1_261_681, quoteSideUsd: 630_000, tradesH1: 916, priceUsd: 1.3915 });

describe("the pool the page's price comes from", () => {
  it("the one where the token trades, not the deepest", () => expect(pickPagePool([deep, busy])?.pool).toBe("clmm-sol"));
  it("CLAUDIA's real list: a $1,287 pool with $2.1M traded in it in a day is not it", () => {
    const junk = pool({ pool: "junk", dex: "md", liquidityUsd: 1_287, quoteSideUsd: 640, priceUsd: 0.00067, tradesH1: 19_000 });
    const real = pool({ pool: "pump", dex: "ps", liquidityUsd: 457_043, quoteSideUsd: 228_000, priceUsd: 0.008668, tradesH1: 166 });
    expect(pickPagePool([junk, real])?.pool).toBe("pump");
    expect(pickPagePool([{ ...junk, dex: "rc" }, real])?.pool).toBe("pump"); // the same pool where bins are not the reason
  });
  it.each([
    ["thin", { liquidityUsd: 24_000, quoteSideUsd: 12_000 }],
    ["a twentieth of the deepest", { liquidityUsd: 280_000, quoteSideUsd: 140_000 }],
    ["3 % off the deepest", { liquidityUsd: 2_000_000, quoteSideUsd: 1_000_000, priceUsd: 1.39 * 1.03 }],
    ["mostly the token itself: $10M listed, $8,000 of USDC", { liquidityUsd: 10_000_000, quoteSideUsd: 8_000 }],
    ["Meteora DLMM, whatever it holds", { dex: "md" as const, liquidityUsd: 3_000_000, quoteSideUsd: 1_500_000 }],
  ])("a hostile pool that trades all the time is not taken: %s", (_, o) => {
    expect(pickPagePool([deep, busy, pool({ pool: "hostile", tradesH1: 100_000, ...o })])?.pool).toBe("clmm-sol");
  });
  it("no pool with real money: no price", () => expect(pickPagePool([pool({ pool: "a", liquidityUsd: 9_000, quoteSideUsd: 4_000 })])).toBeNull());
  it("another pool takes over only with half as many trades again, so the number does not jump between two", () => {
    const b = pool({ pool: "b", tradesH1: 1_000 });
    expect(pickPagePool([deep, busy, b], "clmm-sol")?.pool).toBe("clmm-sol");
    expect(pickPagePool([deep, busy, { ...b, tradesH1: 1_500 }], "clmm-sol")?.pool).toBe("b");
    expect(pickPagePool([deep, b], "gone")?.pool).toBe("b");
  });
});

type Acc = { address: string; owner: string; data: string };
const ray = fx.clmm_ray_sol as unknown as { leg: { pool: string; baseMint: string }; account: Acc; vaultA: Acc; vaultB: Acc; jupiterUsd: number };
const RAY = ray.leg.baseMint, WP = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";
/** the SOL/USDC pool at `usd` */
const solLeg = (usd: number): Acc => {
  const d = Buffer.alloc(653); Buffer.from([63, 149, 209, 12, 225, 128, 99, 9]).copy(d); d.writeBigUInt64LE(1n << 40n, 49);
  const root = BigInt(Math.round(Math.sqrt(usd / 1_000) * 2 ** 64)); d.writeBigUInt64LE(root & ((1n << 64n) - 1n), 65); d.writeBigUInt64LE(root >> 64n, 73);
  new PublicKey(SOL_MINT).toBuffer().copy(d, 101); new PublicKey(USDC_MINT).toBuffer().copy(d, 181);
  return { address: SOL_USD_LEG.pool, owner: WP, data: d.toString("base64") };
};
const pair = (address: string, h1: number, liq = 1_261_681) => ({ pairAddress: address, baseToken: { address: RAY }, quoteToken: { address: SOL_MINT }, priceUsd: "1.2", priceNative: String(1.2 / fx.solUsd), liquidity: { usd: liq, base: liq / 2.4, quote: liq / 2 / fx.solUsd }, txns: { h1: { buys: h1, sells: 0 } }, volume: { h1: 1_000 } });
function world() {
  const accounts = new Map<string, Acc>([ray.account, ray.vaultA, ray.vaultB, solLeg(fx.solUsd)].map((a) => [a.address, a]));
  const w = { t: 1_000_000, rpc: [] as string[][], down: false, pairs: [pair(ray.leg.pool, 916)] as unknown[], accounts };
  const f = (async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://api.dexscreener.com/")) return new Response(JSON.stringify(w.pairs));
    const keys = (JSON.parse(String(init!.body)) as { params: [string[]] }).params[0]; w.rpc.push(keys);
    if (w.down) return new Response("busy", { status: 429 });
    return new Response(JSON.stringify({ result: { value: keys.map((k) => { const a = accounts.get(k); return a ? { owner: a.owner, data: [a.data, "base64"] } : null; }) } }));
  }) as unknown as typeof fetch;
  return { w, reader: new PageReader({ rpcUrl: "http://rpc.test", fetch: f, now: () => w.t }) };
}

describe("reading the chosen pool", () => {
  it("the price of the real Raydium CLMM pool RAY trades in, within 1.5 % of what an aggregator paid then", async () => {
    const { reader } = world(), r = await reader.price(RAY);
    expect(r).toMatchObject({ pool: ray.leg.pool, dex: "rl" }); expect(Math.abs(r!.px / ray.jupiterUsd - 1)).toBeLessThan(0.015);
  });
  it("one read a second for everybody, however often it is asked", async () => {
    const { w, reader } = world(); await reader.price(RAY); const first = w.rpc.length;
    for (let i = 0; i < 50; i++) await reader.price(RAY);
    expect(w.rpc.length).toBe(first);
    w.t += 1_000; await Promise.all(Array.from({ length: 20 }, () => reader.price(RAY))); expect(w.rpc.length).toBe(first + 1);
  });
  it("an address that only DEX Screener calls a pool is not one", async () => {
    const { w, reader } = world(), fake = "So11111111111111111111111111111111111111112";
    w.pairs = [pair(fake, 1_000_000, 50_000_000), ...w.pairs];
    w.accounts.set(fake, { address: fake, owner: "11111111111111111111111111111111", data: ray.account.data });
    expect((await reader.price(RAY))?.pool).toBe(ray.leg.pool);
  });
  it("a node that refuses gives no price, never the last one", async () => {
    const { w, reader } = world(); expect(await reader.price(RAY)).not.toBeNull();
    w.down = true; w.t += 1_000; expect(await reader.price(RAY)).toBeNull();
    w.down = false; w.t += 1_000; expect(await reader.price(RAY)).not.toBeNull();
  });
  it("after a read that failed the next visitors wait a second for the next one, they do not each start another", async () => {
    const { w, reader } = world(); expect(await reader.price(RAY)).not.toBeNull();
    w.down = true; w.t += 1_000; await reader.price(RAY); const n = reader.stats.rpc;
    for (let i = 0; i < 20; i++) expect(await reader.price(RAY)).toBeNull(); expect(reader.stats.rpc).toBe(n);
    w.down = false; w.t += 1_000; expect(await reader.price(RAY)).not.toBeNull();
  });
  it("a visitor who names any mint cannot make it read without end", async () => {
    const { w, reader } = world(); w.pairs = [];
    for (let i = 0; i < 200; i++) await reader.price(new PublicKey(Buffer.alloc(32, i % 250 + 1)).toBase58());
    expect(reader.stats.chosen).toBeLessThanOrEqual(30); expect(await reader.price("not a mint")).toBeNull();
  });
});

describe("the pool price is for looking at", () => {
  const ROOT = join(__dirname, "..", "..");
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? (f === "node_modules" || f === ".next" ? [] : walk(p)) : /\.(ts|tsx)$/.test(f) ? [p] : []; });
  const files = ["app", "components", "hooks", "lib", "scripts"].flatMap((d) => walk(join(ROOT, d))).map((f) => relative(ROOT, f));
  const who = (re: RegExp) => files.filter((f) => re.test(readFileSync(join(ROOT, f), "utf8"))).sort();
  // money-isolation.test.ts fences the live stream; these two ways to the same number are new, so they are fenced here
  it("only the page's own hook asks the route", () => expect(who(/["'`]\/api\/live-price/).filter((f) => f !== "app/api/live-price/route.ts" && f !== "lib/served-routes.ts" /* the list of served addresses names it and asks nothing */)).toEqual(["lib/live/page-price.ts"]));
  it("only the route, the stream server and the reader itself import the pool readers for it", () => expect(who(/from\s+["'][^"']*\/page-(read|pool)["']/)).toEqual(["app/api/live-price/route.ts", "lib/feeds/page-read.ts", "scripts/live-price-server.ts"]));
});

describe("the first look at a token", () => {
  it("costs two node calls for a CLMM pool, not one for every mint too (the free node refused eight tokens at once)", async () => {
    const { w, reader } = world();
    w.accounts.set(RAY, { address: RAY, owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: Buffer.from(Array.from({ length: 82 }, (_, i) => (i === 44 ? 6 : 0))).toString("base64") });
    expect(await reader.price(RAY)).not.toBeNull();
    expect(w.rpc).toHaveLength(2);
  });
});

describe("a node that refuses", () => {
  it("the next one is asked at once, and the first again after a minute", async () => {
    const { w } = world(), seen: string[] = []; let refuse = true;
    const f = (async (url: string, init?: RequestInit) => {
      if (url.startsWith("https://api.dexscreener.com/")) return new Response(JSON.stringify(w.pairs));
      seen.push(url); if (url === "http://one.test" && refuse) return new Response("Connection rate limits exceeded", { status: 429 });
      const keys = (JSON.parse(String(init!.body)) as { params: [string[]] }).params[0];
      return new Response(JSON.stringify({ result: { value: keys.map((k) => { const a = w.accounts.get(k); return a ? { owner: a.owner, data: [a.data, "base64"] } : null; }) } }));
    }) as unknown as typeof fetch;
    const reader = new PageReader({ rpcUrl: ["http://one.test", "http://two.test"], fetch: f, now: () => w.t });
    expect(await reader.price(RAY)).not.toBeNull(); expect(seen.slice(0, 2)).toEqual(["http://one.test", "http://two.test"]);
    expect(seen.filter((u) => u === "http://one.test")).toHaveLength(1);
    refuse = false; w.t += 61_000; seen.length = 0; expect(await reader.price(RAY)).not.toBeNull(); expect(seen[0]).toBe("http://one.test");
  });
});
