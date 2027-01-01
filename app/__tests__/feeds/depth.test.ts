// @vitest-environment node
/** Depth on BOTH sides and everywhere within 25 % of the price. The first rows use real mainnet accounts (depth-real.json), the others pools built here. */
import zlib from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { collectFacts, resetCollectCache, UpstreamError } from "@/lib/feeds/collect";
import { counted, judge, RULES } from "@/lib/feeds/rules";
import { QUOTES } from "@/lib/feeds/user-policy";
import { key, NOW, poolData, programOf, put128, World } from "./world";
import real from "./depth-real.json";

beforeEach(() => resetCollectCache());

const SLICE_OF = (init?: RequestInit): number => (init?.body ? (JSON.parse(init.body as string) as { params: [unknown, { dataSlice: { length: number } }] }).params[1].dataSlice.length : 0);
const run = async (w: World, mint: string, f: typeof fetch = w.fetch) => { const [facts] = await collectFacts([mint], f); return { facts: facts!, v: judge(facts!, RULES.devnet, NOW) }; };

type Sym = keyof typeof real.tokens;
function realWorld(sym: Sym): { w: World; mint: string } {
  const t = real.tokens[sym], w = new World(), accounts = t.accounts as Record<string, { owner: string; z: string }>;
  const account = (k: string) => ({ owner: accounts[k]!.owner, data: zlib.gunzipSync(Buffer.from(accounts[k]!.z, "base64")) });
  const solUsd = real.solUsd, quoteUsd = t.quote === "SOL" ? solUsd : 1;
  w.add({ mint: t.mint, price: t.price, account: account(t.mint), pools: [{ dex: t.dex, quote: t.quote as "SOL", address: t.pool, account: account(t.pool), solUsd, price: t.poolPriceUsd, liq: t.liquidityUsd, quoteUsd: t.quoteAmount * quoteUsd, tokenUsd: t.tokenAmount * t.poolPriceUsd }] });
  for (const k of Object.keys(accounts)) if (k !== t.mint && k !== t.pool) w.accounts.set(k, account(k));
  return { w, mint: t.mint };
}

describe("real mainnet pools", () => {
  it("CASHCAT: $3,809 of the token is in the pool, so $7,618 counts and not $25,259", async () => {
    const { w, mint } = realWorld("CASHCAT"), { facts, v } = await run(w, mint);
    expect(v.status).toBe("refused");
    expect(Math.round(counted(facts.pools[0]!))).toBe(7_618);
    expect(v.reasons.join(" ")).toMatch(/No pool holds at least \$5,500 on each side/);
  });
  it("nOPAL: a pool 1 % wide is nowhere harder to push than an ordinary pool of what is in it, so that counts; its 1 bp fee leaves next to no cap", async () => {
    const { w, mint } = realWorld("nOPAL"), { facts, v } = await run(w, mint);
    expect(Math.round(counted(facts.pools[0]!))).toBe(47_579);
    expect(v).toMatchObject({ status: "ok", tier: "thin", oiCapUsd: 200, testOnly: true });
    expect(judge(facts, RULES.mainnet, NOW)).toMatchObject({ status: "refused", oiCapUsd: 2 });
  });
  it("PENGU (Whirlpool, the token is the second mint) is still standard, counted by what lies within a quarter of the price", async () => {
    const { w, mint } = realWorld("PENGU"), { facts, v } = await run(w, mint);
    expect(v).toMatchObject({ status: "ok", tier: "standard" });
    expect(Math.round(v.liquidityUsd)).toBe(994_317);
    // the token side: the ordinary pool it counts as near the price (less than the $1.09M at the price), not all the $1.33M of the token in the vault
    expect(facts.pools[0]!.tokenSideUsd!).toBeGreaterThan(1_000_000);
    expect(facts.pools[0]!.tokenSideUsd!).toBeLessThan(1_090_000);
  });
  it("buddy (PumpSwap, balanced) is accepted with the same number as before", async () => {
    const { w, mint } = realWorld("buddy"), { v } = await run(w, mint);
    expect(v).toMatchObject({ status: "ok", tier: "thin" });
    expect(Math.round(v.liquidityUsd)).toBe(25_761);
  });
});

it.each(["r4", "rc", "ps"])("%s: little of the token in the pool counts, however much SOL is in it", async (dex) => {
  const w = new World(), { mint } = w.add({ pools: [{ dex, liq: 60_000, quoteUsd: 55_000, tokenUsd: 5_500 }] });
  const { v } = await run(w, mint);
  expect(v).toMatchObject({ status: "refused", liquidityUsd: 11_000 });
});

/** a pool at price 1 (tick 0) with $1M of liquidity on each side, and tick arrays that change it at the ticks given (in L) */
const L = 10n ** 13n, SPACING = 10, TOKEN = 10n ** 13n;
const DISC = { fixed: [69, 97, 189, 190, 110, 7, 66, 187], dynamic: [17, 216, 246, 142, 225, 199, 218, 56], rl: [192, 155, 85, 205, 49, 249, 129, 42] };
function arrays(form: keyof typeof DISC, pool: string, ticks: [number, bigint][]): [string, { owner: string; data: Buffer }][] {
  const dex = form === "rl" ? "rl" : "wp", span = SPACING * (dex === "rl" ? 60 : 88), owner = programOf(dex);
  const starts = [...new Set(ticks.map(([t]) => Math.floor(t / span) * span))];
  return starts.map((start) => {
    const seed = dex === "wp" ? Buffer.from(String(start)) : Buffer.alloc(4);
    if (dex === "rl") seed.writeInt32BE(start);
    const address = PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(pool).toBuffer(), seed], new PublicKey(owner))[0].toBase58();
    const here = new Map(ticks.filter(([t]) => Math.floor(t / span) * span === start));
    const net = (d: Buffer, o: number, v: bigint) => put128(d, o, BigInt.asUintN(128, v));
    let data: Buffer;
    if (form === "rl") {
      data = Buffer.alloc(10_240); data.writeInt32LE(start, 40);
      [...here].forEach(([t, v], i) => { data.writeInt32LE(t, 44 + i * 168); net(data, 48 + i * 168, v); });
    } else if (form === "fixed") {
      data = Buffer.alloc(9_988); data.writeInt32LE(start, 8);
      for (const [t, v] of here) { const o = 12 + ((t - start) / SPACING) * 113; data[o] = 1; net(data, o + 1, v); }
    } else {
      data = Buffer.alloc(60 + 88 + here.size * 112); data.writeInt32LE(start, 8);
      let o = 60;
      for (let i = 0; i < 88; i++) { const v = here.get(start + i * SPACING); if (v === undefined) o += 1; else { data[o] = 1; net(data, o + 1, v); o += 113; } }
    }
    data.set(DISC[form]);
    return [address, { owner, data }];
  });
}
/** `quoteFirst`: SOL is the pool's first mint, the token the second (a flipped pair) */
function holed(form: keyof typeof DISC, ticks: [number, bigint][], quoteFirst = false): { w: World; mint: string; pool: string } {
  const w = new World(), dex = form === "rl" ? "rl" : "wp", mint = key(), pool = key(), sol = QUOTES.SOL.mint;
  const data = poolData(dex, quoteFirst ? sol : mint, quoteFirst ? mint : sol, [TOKEN, 1n << 64n]);
  data.writeUInt16LE(SPACING, dex === "wp" ? 41 : 235);
  if (dex === "wp") data.writeUInt16LE(SPACING, 43); // the fee tier's number: the spacing again in a pool with a fixed fee
  w.add({ mint, pools: [{ dex, address: pool, account: { owner: programOf(dex), data }, liq: 150_000 }] });
  for (const [k, a] of arrays(form, pool, ticks)) w.accounts.set(k, a);
  return { w, mint, pool };
}
/** all liquidity gone between two ticks */
const hole = (from: number, to: number): [number, bigint][] => [[from, -L], [to, L]];
/** and none beyond a tick, above the price (at > 0) or below it */
const gone = (at: number): [number, bigint][] => [[at, at > 0 ? -L : L]];
const counts = async (h: { w: World; mint: string }) => (await run(h.w, h.mint)).v.liquidityUsd;

describe.each(["fixed", "dynamic", "rl"] as const)("%s tick arrays", (form) => {
  it.each([false, true])("nothing from 1 %% away counts as a far smaller pool, above the price and below it (quote first: %s)", async (quoteFirst) => {
    for (const at of [100, -100]) {
      resetCollectCache();
      const n = await counts(holed(form, gone(at), quoteFirst));
      expect(n).toBeGreaterThan(0); expect(n).toBeLessThan(100_000);
    }
    resetCollectCache();
    expect(await counts(holed(form, hole(4_000, 4_100), quoteFirst))).toBe(150_000); // beyond the band
  });
});
it.each(["fixed", "rl"] as const)("%s: the band is a factor of 1.25 each way, the same whichever mint is first", async (form) => {
  for (const quoteFirst of [false, true]) for (const [at, within] of [[2_500, false], [-2_500, false], [2_000, true], [-2_000, true]] as const) {
    resetCollectCache();
    const n = await counts(holed(form, [[at, at > 0 ? -L : L]], quoteFirst));
    if (within) expect(n).toBeLessThanOrEqual(150_000); else expect(n).toBe(150_000);
  }
});

it("Meteora DAMM v2: one range in the pool account; it counts for what lies within it", async () => {
  const one = async (min: number, max: number) => {
    resetCollectCache();
    const w = new World(), mint = key(), data = poolData("m2", mint, QUOTES.SOL.mint, [TOKEN << 64n, 1n << 64n]);
    const root = (p: number) => BigInt(Math.round(Math.sqrt(p) * 2 ** 32)) << 32n;
    put128(data, 424, root(min)); put128(data, 440, root(max));
    w.add({ mint, pools: [{ dex: "m2", account: { owner: programOf("m2"), data }, liq: 150_000 }] });
    const v = await counts({ w, mint });
    expect(w.requests.filter((r) => r.url.includes("mainnet")).length).toBe(1); // no extra read
    return v;
  };
  expect(await one(0.7, 1.3)).toBe(150_000);
  expect(await one(1 / 1.0025, 1.0025)).toBeLessThan(30_000);
  expect(await one(1, 2)).toBe(0);
});

describe("the tick read", () => {
  const failing = (w: World): typeof fetch => async (input, init) => (SLICE_OF(init) === 10_240 ? new Response("no", { status: 500 }) : w.fetch(input, init));
  it("failing is 'cannot check now', never a refusal or a pass", async () => {
    const { w, mint } = holed("fixed", hole(1_000, 1_100));
    await expect(run(w, mint, failing(w))).rejects.toThrow(UpstreamError);
    resetCollectCache();
    const [facts] = await collectFacts([mint], failing(w), [], true); // a search says it per token
    expect(facts!.unchecked).toBe(true);
    expect(judge(facts!, RULES.devnet, NOW)).toMatchObject({ status: "refused", tier: null, reasons: [expect.stringMatching(/could not be checked/)] });
  });
  it("an array of a form not known here is the same", async () => {
    const h = holed("fixed", hole(1_000, 1_100));
    for (const [k] of arrays("fixed", h.pool, hole(1_000, 1_100))) h.w.accounts.get(k)!.data.fill(0, 0, 8);
    await expect(run(h.w, h.mint)).rejects.toThrow(UpstreamError);
  });
});
