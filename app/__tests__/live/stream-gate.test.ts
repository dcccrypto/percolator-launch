// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import WS from "ws";
import { MarketMints, mintsOfFeedList, feedListFrom } from "@/lib/feeds/market-mints";
import { PageReader } from "@/lib/feeds/page-read";
import { PriceHub } from "@/lib/live/hub";
import { startLiveServer, type LiveServer } from "@/lib/live/server";

vi.mock("@/lib/priceStore/dexPoolReader", () => ({
  priceFromAccounts: async (_c: unknown, e: { poolAddress: string }, _d: unknown, _s: unknown, read: (pk: PublicKey) => Promise<{ data: Buffer } | null>) => {
    const a = await read(new PublicKey(e.poolAddress));
    return a ? { priceE6: a.data.readBigUInt64LE(0), source: "x" } : { priceE6: 0n, source: "x", skipped: true };
  },
}));
const { PoolSource } = await import("@/lib/live/sources/pool");

const MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", OTHER = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN";
const POOL_A = "So11111111111111111111111111111111111111112", POOL_B = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const marketsOf = (list: () => string[] | null, o: ConstructorParameters<typeof MarketMints>[1] = {}) => new MarketMints(async () => list(), o);

describe("the tokens that have a market", () => {
  it("an unknown token waits for a fresh look, at most one look per 10 s; a failed look keeps the list", async () => {
    let now = 0, list: string[] | null = [MINT], reads = 0;
    const m = new MarketMints(async () => { reads++; if (!list) throw new Error("down"); return list; }, { now: () => now });
    expect(await m.listed(MINT)).toBe(true);
    list = [MINT, OTHER];
    expect(await m.listed(OTHER)).toBe(false); expect(reads).toBe(1); // too soon to look again
    now += 10_000; expect(await m.listed(OTHER)).toBe(true); expect(reads).toBe(2);
    list = null; now += 60_000; expect(await m.listed(MINT)).toBe(true); await sleep(5); expect(m.has(OTHER)).toBe(true);
  });
  it("a list that is switched off, unfinished or not a list is no list", async () => {
    expect(mintsOfFeedList({ feeds: [{ mint: MINT }, { mint: 3 }, null] })).toEqual([MINT]);
    expect(mintsOfFeedList({ feeds: [], off: true })).toBeNull();
    expect(mintsOfFeedList({ error: "loading", incomplete: true })).toBeNull();
    expect(await feedListFrom("https://app/api/lean/feeds", (async () => new Response("no", { status: 503 })) as never)()).toBeNull();
  });
  it("the page's read does nothing for a token without a market, and strangers' names cost the market tokens nothing", async () => {
    const f = vi.fn(async (_url: unknown) => new Response("[]"));
    const r = new PageReader({ rpcUrl: "http://rpc", fetch: f as never, newPerMin: 2, listed: async (x) => x === MINT });
    for (let i = 0; i < 40; i++) expect(await r.price(new PublicKey(Buffer.alloc(32, i + 1)).toBase58())).toBeNull();
    expect(await r.poolOf(OTHER)).toBeNull();
    expect(f).not.toHaveBeenCalled();
    await r.price(MINT);
    expect(String(f.mock.calls[0]?.[0])).toContain(MINT);
  });
});

describe("the stream", () => {
  const servers: LiveServer[] = [], sockets: WS[] = [];
  afterEach(async () => { sockets.splice(0).forEach((w) => w.terminate()); for (const s of servers.splice(0)) await s.close(); });
  const connect = async (s: LiveServer) => { const ws = new WS(`ws://127.0.0.1:${s.port}`), got: any[] = []; sockets.push(ws); ws.on("message", (d) => got.push(JSON.parse(d.toString()))); await new Promise((r) => ws.on("open", r)); await sleep(30); return { ws, got }; };
  const fake = (asked: string[]) => ({ start() {}, stop: async () => {}, sweep() {}, size: () => 0, subs: () => 0, stats: {}, full: () => true, places: () => { asked.push("places"); return []; }, release: () => false, knows: (k: string) => asked.includes(k), ensure: (k: string) => { asked.push(k); return true; } });

  it("says its pool rule and whether it relays the indexer", async () => {
    const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: {}, startSources: () => () => {}, poolRule: 1 }); servers.push(s);
    const { got } = await connect(s);
    expect(got[0]).toMatchObject({ t: "hello", v: 1, rule: 1, feed: false });
  });
  it("watches a pool only for a token with a market: a stranger's name takes no place and pushes nobody out", async () => {
    const asked: string[] = []; let list = [MINT];
    const markets = marketsOf(() => list, { missMs: 0 }); await markets.refresh();
    const s = await startLiveServer({ port: 0, host: "127.0.0.1", sources: {}, startSources: () => () => {}, makePool: () => fake(asked) as never, markets }); servers.push(s);
    const { ws } = await connect(s);
    ws.send(JSON.stringify({ t: "sub", k: [`mint:${OTHER}`] })); await sleep(60);
    expect(asked).toEqual([]); // not even the question who holds the places
    ws.send(JSON.stringify({ t: "sub", k: [`mint:${MINT}`] })); await sleep(60);
    expect(asked).toContain(`mint:${MINT}`);
    list = [MINT, OTHER]; // a market made a moment ago
    ws.send(JSON.stringify({ t: "sub", k: [`mint:${OTHER}`] })); await sleep(60);
    expect(asked).toContain(`mint:${OTHER}`);
  });
  it("a token somebody always watches moves to the busy pool when the rule names another one", async () => {
    let pool = POOL_A, id = 0; const subs = new Map<number, string>();
    const conn = { getAccountInfo: async (pk: PublicKey) => { const b = Buffer.alloc(16); b.writeBigUInt64LE(pk.toBase58() === POOL_A ? 1_000_000n : 2_000_000n); return { data: b, owner: pk }; }, onAccountChange: (pk: PublicKey) => { subs.set(++id, pk.toBase58()); return id; }, removeAccountChangeListener: async (i: number) => { subs.delete(i); }, onSlotChange: () => 1, removeSlotChangeListener: async () => {} } as never;
    const hub = new PriceHub(), src = new PoolSource({ hub, conn, solUsdE6: () => 1n, resolve: async () => ({ pool, dex: "pumpswap" }), coalesceMs: 5, rechooseMs: 30 }); src.start();
    const key = `mint:${MINT}`; src.ensure(key); await sleep(40);
    expect(hub.current(key)?.price).toBe(1); expect(src.subs()).toBe(1);
    pool = POOL_B; src.sweep(new Set([key])); await sleep(60);
    expect(hub.current(key)?.price).toBe(2); expect([...subs.values()]).toEqual([POOL_B]); expect(src.size()).toBe(1);
    await src.stop();
  });
});
