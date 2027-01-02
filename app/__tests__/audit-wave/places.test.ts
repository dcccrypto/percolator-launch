// @vitest-environment node
/** "No room for new tokens now" is said before anybody pays (steer ste4d129, keeper#610 PFP_PUBLIC_FILE): by the price servers' own files, or counted here by tokens and by accounts. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, registerFeed, resetRegistrar } from "@/lib/feeds/registrar";
import { requestFeed } from "@/lib/feeds/client";
import { RULES } from "@/lib/feeds/rules";
import { agreedPlaces, parsePlaces, PLACES_LOOK_MS, placesNow, resetPlaces } from "@/lib/feeds/places";
import { Chain, HOUR, NOW, World } from "../feeds/world";

const h = vi.hoisted(() => ({ chain: null as unknown as import("../feeds/world").Chain }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => h.chain.conn, sendAndConfirmServerTx: (...a: Parameters<import("../feeds/world").Chain["send"]>) => h.chain.send(a[0], a[1], a[2]) }));
// who owns a pool has rows of its own (feeds/owners.test.ts, routes.test.ts): spread over many here. And there is no request here that after() could wait for
vi.mock("@/lib/feeds/owners", async (o) => ({ ...(await o<object>()), checkOwners: async (pool: string) => w.look(pool, { one: 0.9, three: 0.8 }) }));
vi.mock("next/server", async (o) => ({ ...(await o<object>()), after: (f: () => unknown) => void Promise.resolve().then(f) }));
import { POST } from "@/app/api/lean/feeds/route";

type Said = { room?: boolean; max?: number; accounts?: number; waiting?: string[]; at?: number };
const URLS = [0, 1, 2].map((i) => `https://prices.test/tokens-p${i}.json`);
let w: World, said: (Said | null)[] = [], t = NOW, visitor = 0;
const file = (s: Said, now = t) => ({ v: 1, at: s.at ?? Math.floor(now / 1000), tokens: { room: s.room ?? true, max: s.max ?? 60, taken: 1, accounts: { max: s.accounts ?? 98, taken: 3 }, served: [], waiting: s.waiting ?? [] } });
const web: typeof fetch = async (u, i) => { const n = URLS.indexOf(String(u)); if (n < 0) return w.fetch(u, i); const s = said[n]; if (!s) throw new TypeError("down"); return new Response(JSON.stringify(file(s))); };
beforeEach(() => {
  resetCollectCache(); resetFeedLog(); resetRegistrar(); resetPlaces(); w = new World(); h.chain = new Chain(); t = NOW; said = [{}, {}, {}]; h.chain.now = () => t;
  vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(NOW); vi.stubGlobal("fetch", web);
  vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet"); vi.stubEnv("LEAN_FEED_ADMIN_KEYPAIR", JSON.stringify([...h.chain.admin.secretKey]));
  vi.stubEnv("LEAN_PUSHFEED_PROGRAM", h.chain.program.toBase58()); vi.stubEnv("LEAN_PUSHFEED_SET", h.chain.set.toBase58()); vi.stubEnv("LEAN_PLACES_URLS", URLS.join(","));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
const go = (ms: number) => { t += ms; vi.setSystemTime(t); };
const send = (mint: string, quote = false) => POST(new NextRequest("http://app.test/api/lean/feeds", { method: "POST", headers: { origin: "http://app.test", host: "app.test", "x-real-ip": `10.0.0.${visitor++ % 250}` }, body: JSON.stringify({ mint, ...(quote ? { quote } : {}) }) }));
const FULL = { error: expect.stringMatching(/^No room for new tokens now/), full: true };

describe("the price servers' own word", () => {
  it("two of three say there is no room: the quote says so before anybody pays, and nothing is sent", async () => {
    said = [{ room: false }, { room: false }, {}];
    const { mint } = w.add(), q = await send(mint, true);
    expect(q.status).toBe(409); expect(await q.json()).toMatchObject(FULL);
    h.chain.fund(mint); expect((await send(mint)).status).toBe(409); expect(h.chain.sent).toHaveLength(0);
  });
  it("one alone does not close the door; room again after a while opens it", async () => {
    said = [{ room: false }, {}, {}]; const { mint } = w.add();
    expect((await send(mint, true)).status).toBe(200);
    said = [{ room: false }, { room: false }, { room: false }]; go(PLACES_LOOK_MS + 1); expect((await send(mint, true)).status).toBe(409);
    said = [{}, {}, null]; go(PLACES_LOOK_MS + 1); expect((await send(mint, true)).status).toBe(200);
  });
  it("a feed that is awake but over the limit gets no price: no second market on it, and no waiting for a price that cannot come", async () => {
    const { mint } = w.add(); h.chain.fund(mint); expect((await send(mint)).status).toBe(200);
    const feed = deriveFeedKey(h.chain.admin, h.chain.set, mint).publicKey.toBase58();
    said = [{ waiting: [feed] }, { waiting: [feed] }, {}]; go(PLACES_LOOK_MS + 1);
    const q = await send(mint, true); expect(q.status).toBe(409); expect(await q.json()).toMatchObject(FULL);
  });
  it("their limits count, not ours: two places are two places", async () => {
    said = [{ max: 2 }, { max: 2 }, { max: 200 }];
    for (let i = 0; i < 2; i++) { const { mint } = w.add(); h.chain.fund(mint); expect((await send(mint)).status).toBe(200); }
    expect((await send(w.add().mint, true)).status).toBe(409);
  });
  it("an old file, a broken one and a server that is down say nothing; fewer than two: null, and it never throws", async () => {
    expect(parsePlaces(file({ at: Math.floor(NOW / 1000) - 61 }), NOW)).toBeNull(); expect(parsePlaces(file({}), NOW)).toMatchObject({ room: true, max: 60, accounts: 98 });
    for (const bad of [null, "x", {}, { v: 1, at: NOW / 1000 }, { ...file({}), v: 2 }, { ...file({}), tokens: { ...file({}).tokens, max: -1 } }, { ...file({}), tokens: { ...file({}).tokens, waiting: null } }]) expect(parsePlaces(bad, NOW)).toBeNull();
    const one = parsePlaces(file({ room: false }), NOW); expect(agreedPlaces([one, null, null])).toBeNull();
    said = [{ room: false }, null, null]; expect(await placesNow()).toBeNull(); expect((await send(w.add().mint, true)).status).toBe(200);
    resetPlaces(); vi.stubEnv("LEAN_PLACES_URLS", ""); expect(await placesNow()).toBeNull();
  });
  it("is asked for once for many visitors", async () => {
    let n = 0; const f = (async (u: string) => { n++; return web(u); }) as typeof fetch;
    await Promise.all(Array.from({ length: 20 }, () => placesNow(process.env, f))); expect(n).toBe(3);
  });
});

describe("counted here, without their word", () => {
  const start = async (pools: object[] | undefined, cfg = RULES.devnet) => { const { mint } = w.add(pools ? { pools } : {}); h.chain.fund(mint); return (await registerFeed({ conn: h.chain.conn, admin: h.chain.admin, ids: { program: h.chain.program, set: h.chain.set }, send: h.chain.send, fetch: w.fetch, cfg, now: () => t }, mint, `ip${visitor++}`)).status; };
  it("tokens whose pools need many accounts fill the servers long before the number of tokens does", async () => {
    const dear = () => [0, 1, 2].map(() => ({ dex: "ps", liq: 150_000 }));
    const cfg = { ...RULES.devnet, maxAccounts: 30, mostPools: 3 as const }, got: string[] = [];
    for (let i = 0; i < 5; i++) { got.push(await start(dear(), cfg)); }
    expect(got).toEqual(["created", "created", "created", "full", "full"]); // 9 accounts each, 30 in all
  });
  it("plain pools need one account each: many more fit", async () => {
    const cfg = { ...RULES.devnet, maxAccounts: 30 }, got: string[] = [];
    for (let i = 0; i < 12; i++) got.push(await start([{ dex: "wp", liq: 150_000 }], cfg));
    expect(got.filter((x) => x === "created")).toHaveLength(12);
  });
  it("a place comes back when a token without a market falls asleep", async () => {
    const cfg = { ...RULES.devnet, maxFeeds: 1 }; expect(await start(undefined, cfg)).toBe("created"); expect(await start(undefined, cfg)).toBe("full");
    h.chain.slot += 20_000; go(2 * HOUR + 60_000); expect(await start(undefined, cfg)).toBe("created");
  });
});

describe("the page", () => {
  it("a full house is a plain stop, not a busy server that is asked again and again", async () => {
    const f = (async () => new Response(JSON.stringify({ error: "No room for new tokens now: x", full: true }), { status: 409 })) as typeof fetch;
    await expect(requestFeed(h.chain.set.toBase58(), f, true)).rejects.toMatchObject({ name: "FullError", message: "No room for new tokens now: x" });
  });
});
