// @vitest-environment node
/**
 * Review of pack B, round 3 (26 Dec): what the server does with DexScreener's allowance and with a paid-for, a sleeping and a crowded price feed.
 * F1 the allowance (300 requests a minute for our one address) was counted by nobody: searches used it up and a launch quote failed.
 * F2 presses for one mint waited in one line. F5 a slip of 1 % after paying the rent refused the token without a word about it. F6 a feed whose pools stand off the price was woken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { collectFacts, resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { seenPairs } from "@/lib/feeds/page-pool";
import { deriveFeedKey, registerFeed, resetRegistrar, type Deps } from "@/lib/feeds/registrar";
import { RULES } from "@/lib/feeds/rules";
import { searchTokens } from "@/lib/feeds/tokens";
import { Chain, FEED_RENT, HOUR, NOW, World, type PoolSpec } from "../feeds/world";

const h = vi.hoisted(() => ({ conn: null as unknown, send: null as unknown }));
vi.mock("@/lib/server-rpc", async (o) => ({ ...(await o<object>()), getServerConnection: () => h.conn, sendAndConfirmServerTx: (c: unknown, tx: unknown, s: unknown) => (h.send as (...a: unknown[]) => unknown)(c, tx, s) }));
// who owns a pool has rows of its own (feeds/owners.test.ts, routes.test.ts): spread over many here. And there is no request here that after() could wait for
vi.mock("@/lib/feeds/owners", async (o) => ({ ...(await o<object>()), checkOwners: async (pool: string) => w.look(pool, { one: 0.9, three: 0.8 }) }));
vi.mock("next/server", async (o) => ({ ...(await o<object>()), after: (f: () => unknown) => void Promise.resolve().then(f) }));
import { POST } from "@/app/api/lean/feeds/route";
import { GET } from "@/app/api/lean/tokens/route";

let w: World, c: Chain, t = NOW;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); resetCollectCache(); resetFeedLog(); resetRegistrar(); w = new World(); c = new Chain(); t = NOW; c.now = () => t; });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });
const deps = (): Deps => ({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => t });
const ask = (mint: string, quote = false, ip = "1.1.1.1") => registerFeed(deps(), mint, ip, quote);
const dexAsked = () => w.requests.filter((r) => r.url.includes("api.dexscreener.com")).length;
const many = (n: number) => { for (let i = 0; i < n; i++) for (let k = 0; k < 10; k++) w.add({ symbol: `q${String(i).padStart(3, "0")}x${k}`, pools: [{ dex: "rc", liq: 60_000 }] }); };
const GOOD: PoolSpec[] = [{ dex: "rc", liq: 60_000 }, { dex: "r4", liq: 50_000 }];
type Pair = { pairAddress: string; priceUsd: string; priceNative: string; liquidity: { usd: number; base: number; quote: number } };
const pair = (mint: string, pool: string) => (w.pairs.get(mint) as Pair[]).find((x) => x.pairAddress === pool)!;
/** what is in a pool now, as a part of what was */
const shrink = (mint: string, pool: string, part: number) => { const p = pair(mint, pool); p.liquidity = { usd: p.liquidity.usd * part, base: p.liquidity.base * part, quote: p.liquidity.quote * part }; resetCollectCache(); };

describe("F1: DexScreener's allowance", () => {
  it("40 searches in a minute by two people, then a creator: the quote is answered, no good token is called refused, and the service never refuses us", async () => {
    let asked = 0, no = 0;
    vi.stubGlobal("fetch", (async (u: string, i?: RequestInit) => { if (String(u).includes("api.dexscreener.com") && ++asked > 300) { no++; return new Response("Too Many Requests", { status: 429 }); } return w.fetch(u, i); }) as typeof fetch);
    c.now = () => Date.now(); h.conn = c.conn; h.send = c.send;
    for (const [k, v] of Object.entries({ TRUSTED_PROXY_DEPTH: "1", NEXT_PUBLIC_DEFAULT_NETWORK: "devnet", NEXT_PUBLIC_LEAN_CLUSTER: "devnet", LEAN_PUSHFEED_PROGRAM: c.program.toBase58(), LEAN_PUSHFEED_SET: c.set.toBase58(), LEAN_FEED_ADMIN_KEYPAIR: JSON.stringify([...c.admin.secretKey]) })) vi.stubEnv(k, v);
    many(40);
    const good = w.add({ symbol: "GOOD", pools: GOOD }).mint, HD = (ip: string) => ({ origin: "http://app.test", host: "app.test", "x-forwarded-for": ip, "content-type": "application/json" });
    type Row = { check: { status: string; reasons: string[]; later?: boolean } };
    const search = async (q: string, ip: string) => ((await (await GET(new NextRequest(`http://app.test/api/lean/tokens?q=${q}`, { headers: HD(ip) }))).json()) as { results?: Row[] }).results ?? []; // busy: no rows, and the page asks again
    const rows = (await Promise.all(Array.from({ length: 40 }, (_, i) => search(`q${String(i).padStart(3, "0")}x`, i % 2 ? "5.5.5.5" : "5.5.5.6")))).flat();
    // every row is a good token: it is shown as good, or as one to be looked at again, never with a reason against it
    for (const r of rows) if (r.check.status !== "ok") expect(r.check).toMatchObject({ later: true, reasons: ["Not checked yet. Pick it, and it is checked at once."] });
    expect(rows.filter((r) => r.check.status === "ok").length).toBeGreaterThan(60); // each of the two gets a dozen words, what they send beyond that is theirs to wait for
    expect(asked).toBeLessThanOrEqual(200); // two thirds of the allowance, at most
    const q = await POST(new NextRequest("http://app.test/api/lean/feeds", { method: "POST", headers: HD("9.9.9.9"), body: JSON.stringify({ mint: good, quote: true }) }));
    expect([q.status, ((await q.json()) as { status?: string }).status]).toEqual([200, "unfunded"]);
    expect(no).toBe(0);
  });
  it("launches and the page's own price share the one count, under 300; a minute later it is free again", async () => {
    let now = NOW; vi.spyOn(Date, "now").mockImplementation(() => now);
    const mints = Array.from({ length: 300 }, () => w.add({ pools: GOOD }).mint);
    let ok = 0;
    for (const m of mints) await collectFacts([m], w.fetch, [], false, { share: "launch" }).then(() => ok++, () => {});
    expect(dexAsked()).toBe(ok); expect(ok).toBeGreaterThan(200); expect(ok).toBeLessThan(300);
    await expect(seenPairs(mints.at(-1)!, w.fetch)).rejects.toThrow(); expect(dexAsked()).toBe(ok);
    now += 61_000; await expect(seenPairs(mints.at(-1)!, w.fetch)).resolves.toHaveLength(2);
  });
  it("the same search within a minute costs DexScreener nothing", async () => {
    let now = NOW; vi.spyOn(Date, "now").mockImplementation(() => now);
    many(1);
    await searchTokens("q000x", RULES.devnet, w.fetch, now); const n = dexAsked();
    now += 45_000; await searchTokens("q000x", RULES.devnet, w.fetch, now); expect(dexAsked()).toBe(n);
  });
});

describe("F5: a small slip after the rent is paid", () => {
  const spec: [string, PoolSpec[]][] = [["a side just over the least", [{ dex: "ps", liq: 60_000, quoteUsd: 5_510, tokenUsd: 5_510 }, { dex: "rc", liq: 60_000, quoteUsd: 5_510, tokenUsd: 5_510 }, { dex: "r4", liq: 60_000, quoteUsd: 5_510, tokenUsd: 5_510 }]], ["the pools just over the floor", [{ dex: "ps", liq: 25_100 }]]];
  it.each(spec)("%s: 1 %% less after paying still gets its feed, and another quote says so too", async (_n, pools) => {
    const { mint, pools: at } = w.add({ pools });
    expect((await ask(mint, true)).status).toBe("unfunded"); c.fund(mint);
    at.forEach((p) => shrink(mint, p, 0.99));
    expect((await ask(mint, true)).status).toBe("unfunded");
    expect((await ask(mint)).status).toBe("created");
  });
  it("without the rent the floor is what it was", async () => {
    const { mint, pools } = w.add({ pools: [{ dex: "ps", liq: 25_100 }] }); shrink(mint, pools[0]!, 0.99);
    expect((await ask(mint, true)).status).toBe("refused");
  });
  it("a fall beyond the slack is refused, and the answer says that the rent is paid and is used again", async () => {
    const { mint, pools } = w.add({ pools: [{ dex: "ps", liq: 25_100 }] }); c.fund(mint); shrink(mint, pools[0]!, 0.8);
    const r = await ask(mint);
    expect(r.status === "refused" && r.reasons.at(-1)).toBe("The price feed's rent (0.0036 SOL) is paid and stays at its address: it is used when the token passes and you press again.");
    shrink(mint, pools[0]!, 1.25);
    expect((await ask(mint)).status).toBe("created"); expect(c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.lamports).toBe(FEED_RENT);
  });
});

describe("F6: a sleeping feed whose pools stand off the price", () => {
  const sleeping = async () => {
    const { mint, pools } = w.add({ pools: [{ dex: "ps", liq: 60_000 }, { dex: "rc", liq: 70_000 }, { dex: "r4", liq: 65_000 }, { dex: "ps", liq: 20_000 }] }); c.fund(mint); expect((await ask(mint)).status).toBe("created");
    const logged = JSON.stringify(c.sigs.map((s) => s.memo)), own = pools.filter((p) => logged.includes(p));
    t += 24 * HOUR; c.slot += 200_000; resetCollectCache();
    return { mint, own, free: pools.filter((p) => !own.includes(p)) };
  };
  it("is not woken, and the quote says why", async () => {
    const { mint, own, free } = await sleeping();
    own.forEach((p) => { const x = pair(mint, p); x.priceUsd = String(Number(x.priceUsd) * 1.05); x.priceNative = String(Number(x.priceNative) * 1.05); shrink(mint, p, 0.5); }); free.forEach((p) => shrink(mint, p, 10)); // the one the feed does not list: now by far the deepest, and on the price
    const sent = c.sent.length;
    for (const quote of [true, false]) { const r = await ask(mint, quote); expect(r.status === "refused" && r.reasons[0]).toMatch(/do not agree with its other pools, or with each other, right now/); }
    expect(c.sent).toHaveLength(sent);
  });
  it("on the price it is woken as before", async () => {
    const { mint } = await sleeping(); expect((await ask(mint, true)).status).toBe("asleep"); expect((await ask(mint)).status).toBe("woken");
  });
});

describe("F2: many presses for one mint", () => {
  it("the creator's press after paying waits for two runs, not for the line", async () => {
    const { mint } = w.add({ pools: GOOD });
    let looks = 0; const info = c.conn.getAccountInfo.bind(c.conn);
    h.conn = null; (c.conn as { getAccountInfo: unknown }).getAccountInfo = async (...a: Parameters<typeof info>) => { looks++; await new Promise((r) => setTimeout(r, 5)); return info(...a); };
    const line = Array.from({ length: 60 }, (_, i) => ask(mint, false, `7.7.7.${i}`));
    c.fund(mint);
    const mine = await ask(mint, false, "9.9.9.9");
    expect(["created", "ready"]).toContain(mine.status);
    expect(looks).toBeLessThan(10);
    const all = await Promise.all(line); expect(all.filter((r) => r.status === "created").length).toBeLessThanOrEqual(1);
    expect(c.sent.filter((s) => s.signers.length === 2)).toHaveLength(1); // one feed was made
  });
});
