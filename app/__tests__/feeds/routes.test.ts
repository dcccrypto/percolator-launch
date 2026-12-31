// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetCollectCache, UpstreamError } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { OWNERS_NOW_MS } from "@/lib/feeds/owners";
import { OWNERS_UNREAD, resetRegistrar } from "@/lib/feeds/registrar";
import { BAD_FOR_MS, resetWatch } from "@/lib/feeds/owners-watch";
import { Chain, World, NOW } from "./world";

const h = vi.hoisted(() => ({ chain: null as unknown as import("./world").Chain, sendOptions: [] as unknown[], owners: null as unknown as (pool: string) => Promise<{ one: number; three: number }>, asked: [] as string[], how: [] as unknown[][], later: [] as Promise<unknown>[] }));
// who owns a pool is read by owners.ts, which has rows of its own (owners.test.ts): here every pool is spread over many, unless a row says otherwise
vi.mock("@/lib/feeds/owners", async (o) => ({ ...(await o<object>()), checkOwners: (pool: string, ...how: unknown[]) => { h.asked.push(pool); h.how.push(how.slice(2)); return h.owners(pool).then((s) => w.look(pool, s)); } }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => h.chain.conn, sendAndConfirmServerTx: (...a: [...Parameters<import("./world").Chain["send"]>, unknown?]) => { h.sendOptions.push(a[3]); return h.chain.send(a[0], a[1], a[2]); } }));
// Next runs what is handed to after() once the answer is out; there is no such request here
vi.mock("next/server", async (o) => ({ ...(await o<object>()), after: (f: () => unknown) => { h.later.push(Promise.resolve().then(f)); } }));
import { GET, POST } from "@/app/api/lean/feeds/route";
import { GET as TOKENS } from "@/app/api/lean/tokens/route";

let w: World;
beforeEach(() => {
  resetCollectCache(); resetFeedLog(); resetRegistrar();
  h.owners = async () => ({ one: 0.9, three: 0.8 }); h.asked = []; h.later = []; resetWatch();
  w = new World(); h.chain = new Chain(); h.chain.now = () => Date.now();
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW);
  vi.stubGlobal("fetch", w.fetch);
  vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet");
  vi.stubEnv("LEAN_FEED_ADMIN_KEYPAIR", JSON.stringify([...h.chain.admin.secretKey]));
  vi.stubEnv("LEAN_PUSHFEED_PROGRAM", h.chain.program.toBase58());
  vi.stubEnv("LEAN_PUSHFEED_SET", h.chain.set.toBase58());
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const send = (body: object, origin = "http://app.test") => POST(new NextRequest("http://app.test/api/lean/feeds", { method: "POST", headers: { origin, host: "app.test" }, body: JSON.stringify(body) }));
/** a caller whose wallet has sent the rent */
const post = (mint: unknown, origin?: string) => { if (typeof mint === "string" && mint.length > 30) h.chain.fund(mint); return send({ mint }, origin); };
const get = (q = "") => GET(new NextRequest(`http://app.test/api/lean/feeds${q}`));

describe("routes", () => {
  it("POST then GET, in the contract's shape", async () => {
    const { mint } = w.add();
    const r = await post(mint);
    expect(r.status).toBe(200);
    expect(Object.keys(await r.json()).sort()).toEqual(["displaySymbol", "feed", "flags", "mint", "oiCapUsd", "priceUsd", "signature", "spreadBps", "status", "symbol", "testOnly", "tier", "unitExp"]);
    const list = await (await get()).json();
    expect(list).toMatchObject({ program: h.chain.program.toBase58(), set: h.chain.set.toBase58() });
    expect(list.unread).toEqual([]);
    expect(Object.keys(list.feeds[0]).sort()).toEqual(["createdAt", "displaySymbol", "feed", "flags", "mint", "symbol", "tier", "unitExp"]);
    expect((await (await get(`?mint=${h.chain.set.toBase58()}`)).json()).feeds).toEqual([]);
  });
  it("422 for a token whose pool one owner can empty, 503 when that cannot be read: nothing is made", async () => {
    const { mint, pools } = w.add(); h.owners = async () => ({ one: 0.07, three: 0.02 });
    const r = await post(mint); expect(r.status).toBe(422); expect((await r.json()).reasons[0]).toMatch(/^One owner has most of the pool/); expect(pools).toContain(h.asked[0]);
    // no answer that is older than ten minutes makes a feed, nor one from another price or another depth
    expect(h.how.at(-1)).toEqual([OWNERS_NOW_MS, { price: expect.any(Number), depth: expect.any(Number) }]);
    h.owners = async () => { throw new UpstreamError("no node"); }; const u = await post(mint); expect(u.status).toBe(503); expect((await u.json()).error).toBe(OWNERS_UNREAD);
    expect(h.chain.sent).toHaveLength(0);
  });
  it("GET looks at who owns the pools of the feeds that run, after its answer and only with a node of our own; a feed found bad for an hour is marked", async () => {
    const { mint, pools } = w.add(); expect((await post(mint)).status).toBe(200); h.asked = []; h.later = []; h.owners = async () => ({ one: 0.07, three: 0.02 });
    await get(); expect(h.later).toHaveLength(0); vi.stubEnv("LEAN_MAINNET_READ_RPC", "http://node.test"); vi.spyOn(console, "error").mockImplementation(() => {});
    const held = async () => { const r = (await (await get()).json()).feeds[0].held; await Promise.all(h.later); return r; };
    expect(await held()).toBeUndefined(); expect(pools).toContain(h.asked[0]); expect(await held()).toBeUndefined();
    let t = 0; for (; t < BAD_FOR_MS; t += 16 * 60_000) { vi.setSystemTime(NOW + t); expect(await held()).toBeUndefined(); } vi.setSystemTime(NOW + t); await held(); expect(await held()).toBe(true);
  });
  it("402 with the address and the lamports until the rent is there; a quote is a 200 and starts nothing", async () => {
    const { mint } = w.add(), r = await send({ mint }), q = await send({ mint, quote: true });
    expect([r.status, q.status]).toEqual([402, 200]);
    const body = await r.json();
    expect(body).toMatchObject({ status: "unfunded", lamports: (576 + 128) * 5_080, oiCapUsd: 200, testOnly: true, spreadBps: 100 });
    expect(await q.json()).toEqual(body);
    expect(JSON.stringify(body)).not.toContain(JSON.stringify([...h.chain.admin.secretKey]).slice(1, 40));
    expect(h.chain.sent).toHaveLength(0);
  });
  it("422 refused, 403 other origin, 400 bad mint, 503 when the outside is down", async () => {
    const thin = w.add({ pools: [{ liq: 100 }] });
    const r = await post(thin.mint);
    expect(r.status).toBe(422);
    expect(await r.json()).toMatchObject({ status: "refused", reasons: [expect.stringContaining("$100"), expect.stringContaining("is paid and stays")] }); // the helper pays the rent: the answer says so
    expect((await post(thin.mint, "http://evil.test")).status).toBe(403);
    expect((await post("nope")).status).toBe(400);
    vi.stubGlobal("fetch", async () => new Response("", { status: 500 }));
    resetCollectCache();
    expect((await post(thin.mint)).status).toBe(503);
    expect((await TOKENS(new NextRequest("http://app.test/api/lean/tokens?q=abc"))).status).toBe(503);
  });
  it("not available without the env, and never on a mainnet build: listing a token is a 503, the list says off", async () => {
    const { mint } = w.add();
    vi.stubEnv("LEAN_PUSHFEED_SET", "");
    const r = await post(mint); expect([r.status, (await r.json()).error]).toEqual([503, "not available on this deployment"]);
    expect(await (await get()).json()).toEqual({ program: "", set: "", feeds: [], off: true });
    vi.stubEnv("LEAN_PUSHFEED_SET", h.chain.set.toBase58());
    vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "mainnet");
    expect((await post(mint)).status).toBe(503);
    expect(await (await get()).json()).toMatchObject({ feeds: [], off: true });
    expect(h.chain.sent).toHaveLength(0);
  });
  it("token search answers { results }", async () => {
    w.add({ symbol: "ABC" });
    const body = await (await TOKENS(new NextRequest("http://app.test/api/lean/tokens?q=abc"))).json();
    expect(Object.keys(body.results[0]).sort()).toEqual(["ageHours", "check", "decimals", "holders", "icon", "liquidityUsd", "mint", "name", "pools", "priceUsd", "symbol", "topHoldersPct", "volume24hUsd"]);
  });
});

describe("POST guards", () => {
  it("503 and nothing signed when the RPC is not devnet's", async () => {
    const { mint } = w.add();
    h.chain.conn.getGenesisHash = async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    const r = await post(mint);
    expect([r.status, (await r.json()).error]).toEqual([503, "not available on this deployment"]);
    expect(h.chain.sent).toHaveLength(0);
  });
  it("an RPC error is logged by name only and not returned", async () => {
    const { mint } = w.add();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    h.chain.conn.getAccountInfo = async () => { throw new Error("fetch failed: https://rpc.example/?api-key=SECRET"); };
    const r = await post(mint);
    expect(r.status).toBe(503);
    expect(JSON.stringify([await r.json(), log.mock.calls])).not.toContain("SECRET");
    expect(log).toHaveBeenCalledWith("[lean-feeds] Error");
    log.mockRestore();
  });
});

const tokens = (q = "abc") => TOKENS(new NextRequest(`http://app.test/api/lean/tokens?q=${q}`));
const answer = async (r: Response) => [r.status, await r.json()];
const OFF = [503, { error: "not available on this deployment", off: true }];

describe("the two reads are off unless the feature is on", () => {
  it.each<[string, string, string]>([
    ["no program", "LEAN_PUSHFEED_PROGRAM", ""], ["no set", "LEAN_PUSHFEED_SET", ""], ["a mainnet build", "NEXT_PUBLIC_LEAN_CLUSTER", "mainnet"],
  ])("%s: both say off and ask nobody", async (_n, name, value) => {
    vi.stubEnv("LEAN_FEED_ADMIN_KEYPAIR_FILE", "");
    vi.stubEnv(name, value);
    w.add({ symbol: "ABC" });
    // the list is asked for on every page: "off" is a 200 there (a 503 would be a console error for everybody), and it lists nothing
    expect(await answer(await get())).toEqual([200, { program: "", set: "", feeds: [], off: true }]);
    expect(await answer(await tokens())).toEqual(OFF);
    expect(w.requests).toEqual([]);
  });
  it("no admin key: no search and nothing new, but the feeds that exist are still listed, for the people with positions on them", async () => {
    vi.stubEnv("LEAN_FEED_ADMIN_KEYPAIR_FILE", ""); vi.stubEnv("LEAN_FEED_ADMIN_KEYPAIR", "");
    expect(await answer(await tokens())).toEqual(OFF);
    const r = await get(); expect(r.status).toBe(200); expect(Array.isArray((await r.json()).feeds)).toBe(true);
  });
  it("an RPC that is not devnet's: both refuse", async () => {
    h.chain.conn.getGenesisHash = async () => "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
    w.add({ symbol: "ABC" });
    for (const r of [await get(), await tokens()]) expect([r.status, (await r.json()).error]).toEqual([503, "not available on this deployment"]);
    expect(w.requests).toEqual([]);
  });
});

describe("a feed log still being read", () => {
  it("the list answers 503 'still loading', which the app does not take for an empty list", async () => {
    expect((await post(w.add().mint)).status).toBe(200); resetFeedLog(); // there is a feed, and its memo is not among what can be read
    h.chain.conn.getSignaturesForAddress = (async () => Array.from({ length: 1_000 }, (_, i) => ({ signature: `j${i}`, memo: "x", err: null, blockTime: Math.floor(NOW / 1000) - 600 }))) as never;
    const [status, body] = await answer(await get());
    expect(status).toBe(503);
    expect(body).toEqual({ error: expect.stringContaining("still loading"), incomplete: true });
  });
});

describe("what is sent and what is logged", () => {
  it("the transaction is simulated before it is sent", async () => {
    h.sendOptions.length = 0;
    expect((await post(w.add().mint)).status).toBe(200);
    expect(h.sendOptions).toEqual([{ skipPreflight: false }]);
  });
  it("a token search that fails logs no error message", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", async () => { throw new Error('Headers.append: "SECRETKEY" is an invalid header value.'); });
    const r = await tokens();
    expect(r.status).toBe(503);
    expect(JSON.stringify([await r.json(), log.mock.calls])).not.toContain("SECRET");
    expect(log).toHaveBeenCalledWith("[lean-tokens] search failed: UpstreamError");
    log.mockRestore();
  });
});
