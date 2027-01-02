// @vitest-environment node
/**
 * Review of pack B, round 4 (27 Dec). F1: what strangers send uses up what the server may ask DexScreener and Jupiter, and a creator's press with it. F2: a feed that runs was not looked at, and
 * two pools of one stranger could set the middle price of three. F3: two tabs that see the first price together. F5: one address and the chart's key. F8: guards without a row.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { NextRequest } from "next/server";
import { BUSY_STALE_MS, FACTS_AT_ONCE, resetCollectCache } from "@/lib/feeds/collect";
import { DEX_PER_MINUTE, dexFetch, resetDexQuota, WORDS_PART } from "@/lib/feeds/dex-quota";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, LIVE_WAIT_MS, registerFeed, resetRegistrar } from "@/lib/feeds/registrar";
import { agreedPlaces, type Places } from "@/lib/feeds/places";
import { ownPrice, RULES, type PoolFact } from "@/lib/feeds/rules";
import { searchTokens } from "@/lib/feeds/tokens";
import { feedEventsInMemo } from "@/lib/feeds/user-policy";
import { claimLaunch, CLAIM_MS } from "@/lib/engine/addons/token-launch/state";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { Chain, HOUR, key, NOW, World, type PoolSpec } from "../feeds/world";

let w: World, c: Chain, f: typeof fetch;
const GOOD: PoolSpec[] = [{ dex: "rc", liq: 60_000 }, { dex: "r4", liq: 50_000 }], HIM = (i: number) => `203.0.${113 + (i >> 8)}.${i & 255}`;
/** three pools a feed, as before `mostPools`: the harder case for these rows, and what a feed of three does when one exists */
const ask = (mint: string, ip: string, quote = true) => registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: f, cfg: { ...RULES.devnet, mostPools: 3 }, now: () => Date.now() }, mint, ip, quote)
  .then((r) => r as unknown as { status: string; reasons?: string[]; priceUsd?: number; oiCapUsd?: number; testOnly?: true }, (e: Error) => ({ status: `threw ${e.message}` }) as { status: string; reasons?: string[]; priceUsd?: number; oiCapUsd?: number; testOnly?: true });
const account = (mint: string) => c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data;
/** the price servers' word on a feed: a price now, and the most that may be open */
const pushed = (mint: string, usd: number, capUsd?: number) => { const d = account(mint); d.writeBigUInt64LE(BigInt(c.slot - 5), 24); d.writeBigUInt64LE(BigInt(Math.round(usd * 10 ** -d.readInt8(38))), 512); if (capUsd) d.writeBigUInt64LE(BigInt(capUsd) * 1_000_000n, 528); };
const made = async (pools: PoolSpec[], price = 0.01) => { const t = w.add({ price, pools }); c.fund(t.mint); expect((await ask(t.mint, "9.9.9.9", false)).status).toBe("created"); return { ...t, listed: (feedEventsInMemo(c.sigs.at(-1)!.memo)[0] as unknown as { p: string[][] }).p.map((x) => x[1]!) }; };
type Pair = { pairAddress: string; priceUsd: string; priceNative: string; liquidity: { usd: number; base: number; quote: number } };
/** a pool that was emptied down to a few dollars, its price wherever its owner likes */
const emptied = (mint: string, pool: string, usd: number, price: number) => { const p = (w.pairs.get(mint) as Pair[]).find((x) => x.pairAddress === pool)!; p.priceUsd = `${price}`; p.priceNative = `${price / 100}`; p.liquidity = { usd, base: usd / 2 / price, quote: usd / 200 }; };
/** the clock stands still; `timers`: the waits too, until the row moves them on */
const clocks = (timers: boolean) => { vi.useRealTimers(); vi.useFakeTimers({ toFake: timers ? ["Date", "setTimeout", "clearTimeout"] : ["Date"] }); vi.setSystemTime(NOW); };
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };
beforeEach(() => {
  clocks(false); vi.spyOn(console, "error").mockImplementation(() => {});
  resetRegistrar(); resetCollectCache(); resetDexQuota(); resetFeedLog(); w = new World(); c = new Chain(); c.now = () => Date.now(); f = w.fetch;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("F1: what a stranger sends does not stop a creator", () => {
  /** five minutes; a person asks for a new token each 20 s; one address searches for made-up words. Jupiter takes 60 a minute from the server and refuses the rest */
  const words = async (perMin: number, paid: boolean) => {
    clocks(true); resetCollectCache(FACTS_AT_ONCE); const hits: number[] = []; let no = 0;
    f = async (u, init) => { if (new URL(String(u)).host.includes("jup.ag")) { const t = Date.now(); while (hits.length && t - hits[0]! >= 60_000) hits.shift(); if (hits.length >= 60) { no++; return new Response("rate", { status: 429 }); } hits.push(t); } return w.fetch(u, init); };
    const said: Record<string, number> = {}, all: Promise<unknown>[] = []; let n = 0;
    for (let ms = 0; ms < 300_000; ms += 500) {
      if (ms % (60_000 / perMin) < 500) all.push(searchTokens(`zzqx${n++}`, RULES.devnet, f, Date.now(), HIM(7)).catch(() => {}));
      if (ms >= 60_000 && ms % 20_000 === 0) { const m = w.add().mint; if (paid) c.fund(m); all.push(ask(m, `198.51.100.${ms / 20_000}`, !paid).then((r) => { said[r.status] = (said[r.status] ?? 0) + 1; })); }
      await vi.advanceTimersByTimeAsync(500);
    }
    await vi.advanceTimersByTimeAsync(60_000); await Promise.all(all); return { said, no };
  };
  it.each([[60, false, "unfunded"], [120, false, "unfunded"], [120, true, "created"]])("one address searches %s made-up words a minute: each of 12 others is answered (rent paid: %s), and Jupiter never refuses us", async (perMin, paid, status) => {
    expect(await words(perMin, paid)).toEqual({ said: { [status]: 12 }, no: 0 });
  }, 60_000);
  it("five callers with a script and free quotes: the next person's quote, and the quote and launch on a token whose feed runs, are answered", async () => {
    const run = await made(GOOD); pushed(run.mint, 0.01); later(10 * 60_000);
    for (let i = 0; i < 5; i++) for (let j = 0; j < 30; j++) await ask(key(), HIM(i));
    expect((await ask(w.add().mint, "198.51.100.9")).status).toBe("unfunded");
    expect([(await ask(run.mint, "198.51.100.9")).status, (await ask(run.mint, "198.51.100.9", false)).status]).toEqual(["ready", "ready"]);
  });
  it("hundreds of addresses together: a token whose feed runs needs no service at all, one that was quoted goes on, and a new one is told to try again", async () => {
    const run = await made(GOOD), quoted = w.add({ pools: GOOD }).mint; pushed(run.mint, 0.0102, 700); expect((await ask(quoted, "198.51.100.8")).status).toBe("unfunded"); later(BUSY_STALE_MS - 60_000);
    const flood = async () => { for (let i = 0; i < 200; i++) await Promise.allSettled([ask(key(), HIM(i)), ask(key(), HIM(i))]); for (let i = 0; i < 200; i++) await dexFetch("https://x.test", undefined, (async () => new Response("[]")) as typeof fetch, "launch", HIM(i)).catch(() => {}); };
    await flood();
    for (const quote of [true, false]) { const r = await ask(run.mint, "198.51.100.9", quote); expect(r).toMatchObject({ status: "ready" }); expect(r.priceUsd).toBeCloseTo(0.0102, 6); } // its own price and its own cap, from the chain
    expect((await ask(quoted, "198.51.100.8")).status).toBe("unfunded");
    c.fund(quoted); expect((await ask(quoted, "198.51.100.8", false)).status).toBe("created");
    expect((await ask(w.add().mint, "198.51.100.9")).status).toMatch(/busy/);
  });
  it("the services do not answer at all: a token whose feed runs is answered within seconds, with what the price servers wrote on the chain", async () => {
    const run = await made(GOOD); pushed(run.mint, 0.02, 700); later(HOUR); resetCollectCache(); pushed(run.mint, 0.02, 700); f = () => new Promise<Response>(() => {});
    for (const quote of [true, false]) { const t = performance.now(), r = await ask(run.mint, "198.51.100.9", quote); expect(performance.now() - t).toBeLessThan(LIVE_WAIT_MS + 3_000); expect(r).toMatchObject({ status: "ready", oiCapUsd: 700 }); expect(r.priceUsd).toBeCloseTo(0.02, 6); expect(r.testOnly).toBeUndefined(); }
  }, 20_000);
  it("190 junk tokens with their rent paid once, pressed from three addresses for four minutes: launches, quotes and searches of others go on", async () => {
    const junk = Array.from({ length: 190 }, () => { const { mint } = w.add({ pools: [{ dex: "rc", liq: 900 }] }); c.fund(mint); return mint; }), out: string[] = []; let k = 0;
    for (let s = 0; s < 240; s++) {
      later(1_000); for (let h = 0; h < 6; h++) await ask(junk[k++ % junk.length]!, HIM(h % 3), false);
      if (s === 100 || s === 170 || s === 230) { const paid = w.add({ pools: GOOD }).mint, fresh = w.add({ pools: GOOD }).mint, word = `FIND${s}`; w.add({ symbol: word, pools: GOOD }); c.fund(paid);
        out.push(`${(await ask(paid, "9.9.9.1", false)).status} ${(await ask(fresh, "9.9.9.2")).status} ${(await searchTokens(word, RULES.devnet, f, Date.now(), "9.9.9.3"))[0]?.check.status}`); }
    }
    expect(out).toEqual(["created unfunded ok", "created unfunded ok", "created unfunded ok"]);
  }, 60_000);
  it("one IPv6 connection owns many blocks: together they get the first few of one caller, not of hundreds", async () => {
    const none = (async () => new Response("[]")) as typeof fetch, got = await Promise.allSettled(Array.from({ length: 256 }, (_, i) => dexFetch("https://x.test", undefined, none, "asked", `2001:db8:7:${i.toString(16)}::/64`)));
    expect(got.filter((x) => x.status === "fulfilled")).toHaveLength(42); // two first ones and the 40 that all scripts share
    expect((await ask(w.add().mint, "2001:db8:8:1::/64")).status).toBe("unfunded");
  });
  it("whatever is asked, no more than the service allows goes out", async () => {
    let sent = 0; const count = (async () => { sent++; return new Response("[]"); }) as typeof fetch;
    for (const share of ["other", "asked", "launch"] as const) for (let i = 0; i < 600; i++) await dexFetch("https://x.test", undefined, count, share, HIM(i)).catch(() => {});
    expect(sent).toBe(DEX_PER_MINUTE);
    for (let i = 0; i < 300; i++) await dexFetch("https://x.test", undefined, count).catch(() => {}); expect(sent).toBe(DEX_PER_MINUTE);
  });
  it("this minute's searches are used up: a verified token is found by its name and any token by its address", async () => {
    const known = w.add({ symbol: "BONKY", pools: GOOD }).mint, other = w.add({ symbol: "ZZTOP", verified: false, pools: GOOD }).mint;
    for (let i = 0; i < 200; i++) await searchTokens(`qq${i}`, RULES.devnet, f, Date.now(), HIM(i)).catch(() => {});
    expect(w.requests.filter((r) => r.url.includes("/search?")).length).toBeLessThanOrEqual(WORDS_PART.all);
    expect((await searchTokens("bonky", RULES.devnet, f, Date.now(), "9.9.9.1")).map((x) => [x.mint, x.check.status])).toEqual([[known, "ok"]]);
    expect((await searchTokens(other, RULES.devnet, f, Date.now(), "9.9.9.1")).map((x) => [x.mint, x.check.status])).toEqual([[other, "ok"]]);
    await expect(searchTokens("zzto", RULES.devnet, f, Date.now(), "9.9.9.1")).rejects.toThrow(/busy/);
  });
});

describe("F2: a feed that runs is looked at like one that sleeps", () => {
  it("the one pool it was made from was left: no market at half the token's price, in the quote and the press", async () => {
    const { mint, pools } = await made([{ dex: "ps", liq: 200_000 }]); later(48 * HOUR); resetCollectCache(); emptied(mint, pools[0]!, 40, 0.01);
    w.add({ mint, price: 0.02, pools: [{ dex: "rc", liq: 400_000, ageH: 30 }] }); pushed(mint, 0.01);
    for (const quote of [true, false]) expect(await ask(mint, "4.4.4.4", quote)).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/^Too many of the pools .* hold less than \$5,000/)] });
  });
  it("two of its three pools were emptied and stand elsewhere: refused, asleep and running", async () => {
    const { mint, pools, listed } = await made([{ dex: "ps", liq: 60_000 }, { dex: "rc", liq: 40_000 }, { dex: "r4", liq: 40_000 }]); expect(listed).toHaveLength(3); later(2 * HOUR); resetCollectCache();
    emptied(mint, pools[1]!, 40, 0.014); emptied(mint, pools[2]!, 40, 0.014); c.slot += 30_000;
    expect((await ask(mint, "2.2.2.2")).status).toBe("refused"); pushed(mint, 0.014); expect((await ask(mint, "3.3.3.3")).status).toBe("refused"); expect((await ask(mint, "3.3.3.3", false)).status).toBe("refused");
  });
  it("one of three holds nothing at all: its price servers would say nothing, so it is not woken; while it runs it is as good as before", async () => {
    const { mint, pools } = await made([{ dex: "ps", liq: 60_000 }, { dex: "rc", liq: 40_000 }, { dex: "r4", liq: 40_000 }]); later(2 * HOUR); resetCollectCache(); w.pairs.set(mint, (w.pairs.get(mint) as Pair[]).filter((p) => p.pairAddress !== pools[2])); c.slot += 30_000;
    for (const quote of [true, false]) expect(await ask(mint, "2.2.2.2", quote)).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/One of the pools .* is empty now/)] });
    pushed(mint, 0.01); expect((await ask(mint, "3.3.3.3", false)).status).toBe("ready");
  });
  it.each([[0.0104, "ready"], [0.0107, "refused"], [0.0093, "refused"]])("its price is %s while the pools say 0.01: %s", async (at, status) => {
    const { mint } = await made(GOOD); later(HOUR); resetCollectCache(); pushed(mint, at); for (const quote of [true, false]) expect((await ask(mint, "2.2.2.2", quote)).status).toBe(status);
  });
  it.each([[60_000, 16_000], [200_000, 52_000], [1_000_000, 260_000]])("an honest pool of $%s and a stranger's two of $%s each, a day or eight old: never two of his in one feed", async (honest, his) => {
    for (const ageH of [25, 8 * 24]) { const t = w.add({ pools: [{ dex: "ps", liq: honest }, { dex: "rc", liq: his, ageH }, { dex: "r4", liq: his, ageH }] }); c.fund(t.mint); expect((await ask(t.mint, `9.9.${ageH}.9`, false)).status).toBe("created");
      const listed = (feedEventsInMemo(c.sigs.at(-1)!.memo)[0] as unknown as { p: string[][] }).p.map((x) => x[1]); expect(listed.filter((p) => t.pools.slice(1).includes(p!)).length).toBeLessThanOrEqual(ageH === 25 ? 0 : 1); expect(listed).toContain(t.pools[0]); }
  });
});

describe("F3: two tabs that see the first price together", () => {
  const me = Keypair.generate().publicKey, mint = key(), wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms)), locks = () => {
    const held = new Set<string>(); return { request: async (n: string, _o: { ifAvailable: true }, g: (l: unknown) => Promise<void>) => { if (held.has(n)) return g(null); held.add(n); try { await g({}); } finally { held.delete(n); } } };
  };
  it.each([["with the browser's locks", true], ["with the notes alone", false]])("%s: one of them goes on, also when both write in the same moment, and the next one may when it is over", async (_, on) => {
    clocks(true); const store = memoryLaunchStore(), l = on ? locks() : null, claim = () => claimLaunch(store, me, mint, Date.now, wait, l);
    const two = Promise.all([claim(), claim(), claim()]); await vi.advanceTimersByTimeAsync(500); const got = await two; expect(got.filter(Boolean)).toHaveLength(1);
    const late = claim(); await vi.advanceTimersByTimeAsync(500); expect(await late).toBeNull();
    got.find(Boolean)!(); await vi.advanceTimersByTimeAsync(1); const next = claim(); await vi.advanceTimersByTimeAsync(500); expect(await next).toBeTruthy();
  });
  it("another token or another wallet is not held up; a tab that is gone lets go by itself; locks that do not work decide nothing", async () => {
    clocks(true); const store = memoryLaunchStore(), go = async (p: Promise<unknown>) => { await vi.advanceTimersByTimeAsync(500); return p; }; expect(await go(claimLaunch(store, me, mint, Date.now, wait, null))).toBeTruthy();
    expect(await go(claimLaunch(store, me, key(), Date.now, wait, null))).toBeTruthy(); expect(await go(claimLaunch(store, Keypair.generate().publicKey, mint, Date.now, wait, null))).toBeTruthy();
    expect(await go(claimLaunch(store, me, mint, Date.now, wait, null))).toBeNull(); later(CLAIM_MS); expect(await go(claimLaunch(store, me, mint, Date.now, wait, { request: async () => { throw new Error("SecurityError"); } }))).toBeTruthy();
  });
});

it("F5: one address that pages a known chart back all the time gets 24 batches a minute, so the site's own key lasts (30 with the 6 of first pictures, lib/chart-allowance.ts); others are not held up", async () => {
  vi.stubEnv("COINGECKO_API_KEY", "not-a-real-key"); vi.stubEnv("TRUSTED_PROXY_DEPTH", "1"); let asked = 0; const pool = "8sLbNZoA1cfnvMJLPfp98ZLAnFSYCFApfJKMbiXNLwxj", mint = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263";
  vi.spyOn(globalThis, "fetch").mockImplementation(async (u) => { if (String(u).includes("/ohlcv/")) { asked++; return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [[1_700_000_000, 1, 1, 1, 1, 1]] } } })); } return new Response(JSON.stringify({ data: { relationships: { top_pools: { data: [{ id: `solana_${pool}` }] } } }, included: [] })); });
  const { GET } = await import("@/app/api/chart/[mint]/route"), page = (before: number, ip: string) => GET(new NextRequest(`http://app.test/api/chart/${mint}?timeframe=minute&before=${before}`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ mint }) });
  for (let i = 0; i < 600; i++) await page(1_700_000_000 + i, "203.0.113.7"); expect(asked).toBe(24);
  expect(((await (await page(1_700_009_000, "198.51.100.3")).json()) as { candles: unknown[] }).candles).toHaveLength(1); // somebody else
  expect(((await (await page(1_700_000_005, "203.0.113.7")).json()) as { candles: unknown[] }).candles).toHaveLength(1); // what is known costs nothing
});

describe("F8: two guards that had no row", () => {
  const said = (waiting: string[]): Places => ({ room: true, max: 100, accounts: 3, waiting: new Set(waiting) });
  it("one server alone cannot say that a feed waits; two can", () => {
    expect([...agreedPlaces([said(["a", "b"]), said(["b"]), said([])])!.waiting]).toEqual(["b"]);
    expect([...agreedPlaces([said(["a"]), said([]), null])!.waiting]).toEqual([]);
  });
  it("the token's own price is taken from pools whose fee can be read, as long as there is one; without any, from the deepest", () => {
    const pool = (pair: string, usd: number, priceUsd: number, feeBp: number | null) => ({ dex: "rc", pair, liquidityUsd: usd, quoteSideUsd: usd / 2, tokenSideUsd: usd / 2, priceUsd, volume24hUsd: usd, createdAtMs: NOW - 90 * 24 * HOUR, feeBp }) as unknown as PoolFact;
    const deep = pool("deep", 400_000, 0.02, null), read = pool("read", 60_000, 0.01, 25);
    expect(ownPrice([deep, read], RULES.devnet, NOW).ref?.pair).toBe("read"); expect(ownPrice([deep, { ...read, feeBp: null }], RULES.devnet, NOW).ref?.pair).toBe("deep");
  });
});
