// @vitest-environment node
/**
 * Round 6 (27 Dec), what a reader of the feed code found. 1/8: pasted addresses filled the line for the names and pushed quoted tokens out. 2: one pool moved by 2% for a moment stopped every press
 * on a running feed. 3: using up the allowance turned a refused feed into a good one. 4: the age asked of a second source was half the stranger's own. 5/6: the note of a tab that is gone, and
 * locks that throw. 7: a picture looked up twice. 9: "nothing new was sent" after a payment whose fate is not known. 10: what the page says a launch takes (the money itself: .it.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { FACTS_AT_ONCE, jupSearch, resetCollectCache, tokenIconUrl } from "@/lib/feeds/collect";
import { dexFetch, resetDexQuota } from "@/lib/feeds/dex-quota";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, registerFeed, resetRegistrar } from "@/lib/feeds/registrar";
import { judge, RULES, type PoolFact, type TokenFacts } from "@/lib/feeds/rules";
import { searchTokens } from "@/lib/feeds/tokens";
import { claimLaunch, CLAIM_MS } from "@/lib/engine/addons/token-launch/state";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { Chain, HOUR, key, NOW, World, type PoolSpec } from "../feeds/world";

let w: World, c: Chain, f: typeof fetch;
const GOOD: PoolSpec[] = [{ dex: "rc", liq: 60_000 }, { dex: "r4", liq: 50_000 }], HIM = (i: number) => `203.0.${113 + (i >> 8)}.${i & 255}`;
type R = { status: string; reasons?: string[]; error?: string };
const ask = (mint: string, ip: string, quote = true): Promise<R> => registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: f, cfg: RULES.devnet, now: () => Date.now() }, mint, ip, quote).then((r) => r as unknown as R, (e: Error) => ({ status: `threw ${e.message}` }));
const pushed = (mint: string, usd: number, capUsd = 700) => { const d = c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data; d.writeBigUInt64LE(BigInt(c.slot - 5), 24); d.writeBigUInt64LE(BigInt(Math.round(usd * 10 ** -d.readInt8(38))), 512); d.writeBigUInt64LE(BigInt(capUsd) * 1_000_000n, 528); };
type Pair = { pairAddress: string; priceUsd: string; priceNative: string; liquidity: { usd: number; base: number; quote: number } };
const pair = (mint: string, pool: string) => (w.pairs.get(mint) as Pair[]).find((x) => x.pairAddress === pool)!;
const priced = (mint: string, pool: string, price: number) => Object.assign(pair(mint, pool), { priceUsd: `${price}`, priceNative: `${price / 100}` });
const clocks = (timers: boolean) => { vi.useRealTimers(); vi.useFakeTimers({ toFake: timers ? ["Date", "setTimeout", "clearTimeout"] : ["Date"] }); vi.setSystemTime(NOW); };
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };
const made = async (pools: PoolSpec[]) => { const t = w.add({ pools }); c.fund(t.mint); expect((await ask(t.mint, "9.9.9.9", false)).status).toBe("created"); return t; };
beforeEach(() => { clocks(false); vi.spyOn(console, "error").mockImplementation(() => {}); resetRegistrar(); resetCollectCache(); resetDexQuota(); resetFeedLog(); w = new World(); c = new Chain(); c.now = () => Date.now(); f = w.fetch; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("1: pasted addresses and the line for the names", () => {
  /** seconds until an answer that is one; the page asks again after a busy one, so does this */
  const secondsTo = async (ask1: () => Promise<R>): Promise<{ status: string; s: number }> => {
    const from = Date.now(); let got: R | undefined;
    void (async () => { for (;;) { const r = await ask1(); if (!/^threw .*busy/.test(r.status)) { got = r; return; } await new Promise((ok) => setTimeout(ok, 2_000)); } })();
    for (let i = 0; i < 400 && !got; i++) await vi.advanceTimersByTimeAsync(500);
    return { status: got?.status ?? "none", s: (Date.now() - from) / 1000 };
  };
  it.each([[25, HIM], [200, HIM], [250, (i: number) => `2001:db8:7:${i.toString(16)}::/64`]] as const)("%s addresses, 120 made-up tokens a minute each, for 3 minutes: a paid press, a quote and a running feed are answered within seconds, and Jupiter is not asked too often", async (n, of) => {
    clocks(true); resetCollectCache(FACTS_AT_ONCE); const run = await (async () => { const p = made(GOOD); await vi.advanceTimersByTimeAsync(1_000); return p; })(), paid = w.add({ pools: GOOD }).mint, fresh = w.add({ pools: GOOD }).mint; c.fund(paid);
    let k = 0; const send = () => { for (let j = 0; j < n * 2; j++) void searchTokens(key(), RULES.devnet, f, Date.now(), of(k++ % n)).catch(() => {}); };
    for (let s = 0; s < 180; s++) { send(); await vi.advanceTimersByTimeAsync(1_000); }
    pushed(run.mint, 0.01); let on = true; const more = () => { if (on) { send(); setTimeout(more, 1_000); } }; more(); const said = await Promise.all([secondsTo(() => ask(paid, "198.51.100.8", false)), secondsTo(() => ask(run.mint, "198.51.100.7"))]), quote = await secondsTo(() => ask(fresh, "198.51.100.9")); on = false;
    expect(said.map((x) => x.status)).toEqual(["created", "ready"]); expect(quote.status).toBe("unfunded"); for (const x of [...said, quote]) expect(x.s).toBeLessThanOrEqual(8);
    expect(w.requests.filter((r) => r.url.includes("/search?")).length).toBeLessThanOrEqual(FACTS_AT_ONCE + 4 * 15); // the pace of the line, whatever stands in it
  }, 60_000);
  it.each([[10, 3_000, 1], [16, 3_000, 2], [20, 1_500, 4]])("%s running feeds, a quote on one of them every %s ms from %s addresses: a quote and a pasted address of others are answered within seconds, and so is a paid launch", async (n, every, ips) => {
    clocks(true); resetCollectCache(FACTS_AT_ONCE); f = async (u, i) => { if (String(u).includes("/search?")) await new Promise((r) => setTimeout(r, 300)); return w.fetch(u, i); };
    const run: string[] = []; for (let i = 0; i < n; i++) { const t = w.add({ pools: GOOD }); c.fund(t.mint); const p = ask(t.mint, HIM(i), false); await vi.advanceTimersByTimeAsync(5_000); expect((await p).status).toBe("created"); run.push(t.mint); }
    const [fresh, paid, pasted] = [0, 0, 0].map(() => w.add({ pools: GOOD }).mint) as [string, string, string]; c.fund(paid); let k = 0, on = true;
    const flood = () => { if (!on) return; setTimeout(flood, every); const j = k++; for (const m of run) pushed(m, 0.01); void ask(run[j % n]!, HIM(200 + (j % ips))); }; flood(); await vi.advanceTimersByTimeAsync(120_000);
    const [quote, launch, found] = await Promise.all([secondsTo(() => ask(fresh, "198.51.100.9")), secondsTo(() => ask(paid, "198.51.100.8", false)), secondsTo(() => searchTokens(pasted, RULES.devnet, f, Date.now(), "198.51.100.7").then((r) => ({ status: `${r.length} found` }), (e: Error) => ({ status: `threw busy ${e.message}` })))]); on = false;
    expect([quote.status, launch.status, found.status]).toEqual(["unfunded", "created", "1 found"]); for (const x of [quote, launch, found]) expect(x.s).toBeLessThanOrEqual(12);
  }, 60_000);
  it("a line that is full says so at once instead of growing", async () => {
    clocks(true); resetCollectCache(FACTS_AT_ONCE); f = async (u, i) => { if (String(u).includes("/search?")) await new Promise((r) => setTimeout(r, 1_000)); return w.fetch(u, i); };
    let busy = 0; for (let i = 0; i < 600; i++) void searchTokens(key(), RULES.devnet, f, Date.now(), HIM(i)).catch(() => { busy++; });
    await vi.advanceTimersByTimeAsync(10); expect(busy).toBeGreaterThan(300); await vi.advanceTimersByTimeAsync(10_000);
    const one = searchTokens(key(), RULES.devnet, f, Date.now(), "198.51.100.1"); await vi.advanceTimersByTimeAsync(10_000); await expect(one).resolves.toHaveLength(1);
  });
  it("8: a token that was quoted is still known after nine minutes of made-up addresses, when the services have nothing left", async () => {
    const quoted = w.add({ pools: GOOD }).mint; expect((await ask(quoted, "198.51.100.8")).status).toBe("unfunded"); let k = 0;
    for (let m = 0; m < 9; m++) { later(60_000); for (let i = 0; i < 400; i++) await searchTokens(key(), RULES.devnet, f, Date.now(), HIM(k++ % 200)).catch(() => {}); }
    for (let i = 0; i < 200; i++) await dexFetch("https://x.test", undefined, (async () => new Response("[]")) as typeof fetch, "asked", HIM(i)).catch(() => {});
    expect((await ask(quoted, "198.51.100.8")).status).toBe("unfunded");
  }, 60_000);
  it("7: the picture of a token that a search has just found is not looked up again", async () => {
    const { mint } = w.add({ symbol: "PICT", pools: GOOD }), asked = () => w.requests.filter((r) => r.url.includes("/search?")).length; await jupSearch("PICT", f, "1.1.1.1");
    expect(asked()).toBe(1); expect(await tokenIconUrl(mint, f)).toBe("https://example.org/i.png"); expect(asked()).toBe(1);
  });
});

describe("2: a pool that is moved for a moment, and a feed that runs", () => {
  it.each([["of two, the lesser", GOOD, 1], ["of two, the deeper", GOOD, 0], ["the deepest of five", [{ dex: "ps", liq: 60_000 }, { dex: "rc", liq: 25_000 }, { dex: "r4", liq: 20_000 }, { dex: "ps", liq: 20_000 }, { dex: "ps", liq: 20_000 }], 0]] as [string, PoolSpec[], number][])("%s, by 2.1%%: the feed's price is right, so nobody is turned away", async (_n, pools, i) => {
    const t = await made(pools); later(HOUR); pushed(t.mint, 0.01); priced(t.mint, t.pools[i]!, 0.01021);
    expect((await ask(t.mint, "4.4.4.4")).status).toBe("ready"); priced(t.mint, t.pools[i]!, 0.01); expect((await ask(t.mint, "198.51.100.9", false)).status).toBe("ready");
  });
  it("a feed whose own price is off is refused as before, and one that sleeps is still held to the 2%", async () => {
    const t = await made(GOOD); later(HOUR); pushed(t.mint, 0.0107); expect(await ask(t.mint, "4.4.4.4")).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/more than 5% from the price/)] });
    const s = await made(GOOD); later(HOUR); priced(s.mint, s.pools[1]!, 0.01021); expect(await ask(s.mint, "4.4.4.5")).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/do not agree with its other pools, or with each other, right now/)] });
  });
});

describe("3: a look that fails is no yes", () => {
  /** a running feed whose one pool was emptied, while the token trades at twice its price */
  const bad = async () => { const t = await made([{ dex: "ps", liq: 200_000 }]); later(48 * HOUR); Object.assign(priced(t.mint, t.pools[0]!, 0.01), { liquidity: { usd: 40, base: 2_000, quote: 0.2 } }); w.add({ mint: t.mint, price: 0.02, pools: [{ dex: "rc", liq: 400_000, ageH: 30 }] }); pushed(t.mint, 0.01); return t.mint; };
  const junk = async (n: number, each: number) => { for (let j = 0; j < each; j++) for (let i = 0; i < n; i++) await ask(key(), HIM(i)); };
  const down = (async () => new Response("no", { status: 500 })) as typeof fetch;
  it("who has used up a share of their own is told to try again, never that the feed is good", async () => {
    const mint = await bad(); await junk(1, 20); expect(await ask(mint, HIM(0), false)).toMatchObject({ status: "unavailable", error: expect.stringMatching(/Try again in a minute/) }); expect((await ask(mint, "5.5.5.5", false)).status).toBe("refused");
  });
  it.each([25, 45, 200])("%s addresses use up everybody's: the look at a running feed has requests of its own", async (n) => {
    const mint = await bad(); await junk(n, 4); expect((await ask(mint, "5.5.5.5", false)).status).toBe("refused"); later(130_000); pushed(mint, 0.01); await junk(n, 4); expect((await ask(mint, HIM(1), false)).status).not.toBe("ready");
  });
  it("the turns at the token service are used up, by pasted addresses and looks at other running feeds: the look waits for its turn and still refuses", async () => {
    clocks(true); resetCollectCache(); const start = async <T,>(p: Promise<T>) => { await vi.advanceTimersByTimeAsync(100); return p; };
    const others: string[] = []; for (let i = 0; i < 4; i++) others.push((await start(made(GOOD))).mint); const mint = await start(bad()); for (const m of others) pushed(m, 0.01); resetCollectCache(FACTS_AT_ONCE);
    for (let i = 0; i < 20; i++) { void searchTokens(key(), RULES.devnet, f, Date.now(), HIM(i)).catch(() => {}); await vi.advanceTimersByTimeAsync(20); }
    for (const m of others) { void ask(m, "7.7.7.7"); await vi.advanceTimersByTimeAsync(20); }
    let said = ""; void ask(mint, "5.5.5.5", false).then((r) => { said = r.status; }); await vi.advanceTimersByTimeAsync(10_000); expect(said).toBe("refused");
  });
  it("what the last look refused stays refused for some minutes when the next ones fail", async () => {
    const mint = await bad(); expect((await ask(mint, "5.5.5.5", false)).status).toBe("refused"); later(150_000); f = down; expect((await ask(mint, "6.6.6.6", false)).status).toBe("refused");
  });
  it("the services are down and the feed was never refused: it is as good as the chain says; and a good look ends a refusal", async () => {
    const t = await made(GOOD); later(HOUR); pushed(t.mint, 0.0107); expect((await ask(t.mint, "5.5.5.5")).status).toBe("refused"); later(90_000); pushed(t.mint, 0.01); expect((await ask(t.mint, "5.5.5.5")).status).toBe("ready");
    later(150_000); f = down; expect((await ask(t.mint, "5.5.5.5", false)).status).toBe("ready");
  });
});

describe("4: how old a second source has to be", () => {
  const pool = (n: string, dex: string, usd: number, ageH: number) => ({ dex, pool: n, quote: "SOL", liquidityUsd: usd, quoteSideUsd: usd / 2, tokenSideUsd: usd / 2, priceUsd: 0.01, createdAtMs: NOW - ageH * HOUR, feeBp: 25, vol24hUsd: 0 }) as PoolFact;
  const picked = (pools: PoolFact[], mostPools: 2 | 3 = 3) => { const v = judge({ mint: key(), symbol: "T", name: "T", icon: null, holders: 1, spl: { decimals: 6, mintable: false, freezable: false }, pools, jupPriceUsd: 0.01, firstPoolMs: null, verified: true, copycat: false } as TokenFacts, { ...RULES.devnet, mostPools }, NOW); expect(v.status).toBe("ok"); return v.pools.map((p) => p.pool); };
  const honest = [1, 2, 3, 4, 5].map((i) => pool(`honest${i}`, "ps", 60_000, 1_000));
  it.each([[61_000, 15_300], [59_000, 15_300], [100_000, 25_000], [200_000, 59_000]])("five old pools of 60,000 dollars and a stranger's %s and %s, a day old: never two of his", (a, b) => {
    for (const most of [2, 3] as const) expect(picked([...honest, pool("HIS1", "rc", a, 25), pool("HIS2", "r4", b, 25)], most).filter((x) => x.startsWith("HIS")).length).toBeLessThan(2);
  });
  it("a young token keeps all its sources, also beside a small old pool that could be none", () => {
    const young = [pool("a", "ps", 60_000, 100), pool("b", "rc", 50_000, 90), pool("c", "r4", 40_000, 80)]; expect(picked(young)).toEqual(["a", "b", "c"]); expect(picked([...young, pool("left", "rl", 12_000, 1_000)])).toEqual(["a", "b", "c"]);
  });
});

describe("5 and 6: the claim of a launch", () => {
  const me = Keypair.generate().publicKey, sleep = async () => {}, T = 1_000_000_000_000;
  const locks = () => { const held = new Set<string>(); return { held, request: async (n: string, _o: unknown, g: (l: unknown) => Promise<void>) => { if (held.has(n)) return g(null); held.add(n); try { await g({}); } finally { held.delete(n); } } }; };
  it("a page that was reloaded goes on at once: its lock went with it, and the note it left says nothing", async () => {
    const s = memoryLaunchStore(), mint = key(); expect(await claimLaunch(s, me, mint, () => T, sleep, locks())).toBeTruthy(); expect(await claimLaunch(s, me, mint, () => T + 1_000, sleep, locks())).toBeTruthy();
  });
  it("a clock that was set back: a note from the future holds nobody up; a fresh one does, without locks", async () => {
    const s = memoryLaunchStore(), mint = key(); expect(await claimLaunch(s, me, mint, () => T, sleep, null)).toBeTruthy(); expect(await claimLaunch(s, me, mint, () => T + CLAIM_MS - 1, sleep, null)).toBeNull(); expect(await claimLaunch(s, me, mint, () => T - 200, sleep, null)).toBeNull();
    expect(await claimLaunch(s, me, mint, () => T - HOUR, sleep, null)).toBeTruthy();
  });
  it("locks that throw at once are as good as none: the note decides", async () => {
    const s = memoryLaunchStore(), mint = key(), broken = { request: () => { throw new Error("SecurityError"); } } as never; expect(await claimLaunch(s, me, mint, () => T, sleep, broken)).toBeTruthy(); expect(await claimLaunch(s, me, mint, () => T + 1_000, sleep, broken)).toBeNull();
  });
});
