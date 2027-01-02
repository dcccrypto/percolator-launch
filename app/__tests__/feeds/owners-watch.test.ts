// @vitest-environment node
// Khubair, 27 Dec: a running market whose pool falls under the owner rule takes no new positions on the page, can always be closed, and we are told. No market is ended for it
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { POOL_PROGRAMS } from "@/lib/feeds/collect";
import { feedListJson } from "@/lib/feeds/list-json";
import { namedPools } from "@/lib/feeds/by-name";
import { AGAIN_MS, BAD_FOR_MS, isHeld, resetWatch, STILL_MS, watchOwners } from "@/lib/feeds/owners-watch";
import { OWNERS_MS, resetOwners } from "@/lib/feeds/owners";
import type { Stays } from "@/lib/feeds/rules";
import type { FeedEvent } from "@/lib/feeds/user-policy";
import { key } from "./world";

const h = vi.hoisted(() => ({ feeds: [] as { event: unknown; createdAt: number }[], store: new Map<string, unknown>(), ttl: 0, away: false }));
vi.mock("@/lib/limit-store", () => { const up = () => { if (h.away) throw new Error("away"); }; return { limitStore: () => ({ get: async (k: string) => { up(); return h.store.get(k) ?? null; }, set: async (k: string, v: unknown, o: { ex: number }) => { up(); h.store.set(k, v); h.ttl = o.ex; }, del: async (k: string) => { up(); h.store.delete(k); } }) }; });
vi.mock("@/lib/feeds/feed-log", async (o) => ({ ...(await o<object>()), readFeedLog: async () => h.feeds, seenFeeds: () => h.feeds, unreadFeeds: () => [], feedLogComplete: () => true }));

const GOOD: Stays = { one: 0.7, three: 0.4 }, BAD: Stays = { one: 0.07, three: 0.02 }, MIN = 60_000;
const feed = (...dex: string[]): FeedEvent => ({ f: key(), m: key(), s: "TKN", p: dex.map((d) => [d, key(), "SOL"]) }) as unknown as FeedEvent;
const at = (e: FeedEvent, i = 0): string => e.p[i]![1];
let now = 0, is: Record<string, Stays | Error> = {}, asked: [string, number][] = [], said: string[] = [];
const look = (feeds: FeedEvent[]) => watchOwners(feeds, async (p, most) => { asked.push([p, most]); const s = is[p] ?? GOOD; if (s instanceof Error) throw s; return s; }, () => now);
beforeEach(() => { resetWatch(); now = 1_000_000; is = {}; asked = []; said = []; vi.spyOn(console, "error").mockImplementation((x: unknown) => { said.push(String(x)); }); });
afterEach(() => vi.restoreAllMocks());

/** the page is visited each minute for so long */
const pass = async (feeds: FeedEvent[], ms: number, each = MIN) => { for (const end = now + ms; now < end;) { now += each; await look(feeds); } };
const HOUR = 60 * MIN;

describe("the pools of the feeds that run", () => {
  it("bad for an hour, in every look: new positions stop, and we are told once. Not after two looks, nor after 59 minutes", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await look([e]); expect(asked).toEqual([[at(e), OWNERS_MS]]); let first = 0; const from = now;
    while (now - from < BAD_FOR_MS - MIN) { await pass([e], MIN); expect(isHeld(e)).toBe(false); if (!first && asked.length > 1) first = now - from; } expect(said).toEqual([]);
    expect(first).toBeGreaterThanOrEqual(AGAIN_MS[0]); await pass([e], 16 * MIN); expect(isHeld(e)).toBe(true); expect(asked.length).toBeGreaterThanOrEqual(5); expect(asked.slice(1).every(([, most]) => most === 0), "each one new").toBe(true);
    expect(said).toEqual([expect.stringMatching(new RegExp(`ALERT kind=pool_owners feed=${e.f} token=TKN new_positions=paused ${at(e).slice(0, 6)}:7/2$`))]); await pass([e], 5 * HOUR); expect(isHeld(e)).toBe(true); expect(said).toHaveLength(1);
  });
  it("a running feed goes by the liquidity: little of the money stays, enough of the liquidity does, and nothing is paused; the other way round it is", async () => {
    const e = feed("wp"), f = feed("wp"); is[at(e)] = { one: 0.4, three: 0.15, money: 0.02 }; is[at(f)] = { one: 0.3, three: 0.15, money: 0.9 }; await pass([e, f], 3 * HOUR); expect([isHeld(e), isHeld(f)]).toEqual([false, true]);
  });
  it("a stranger with twice the money of the pool: a minute of it, or fifty, pauses nothing; and when he has paused it, it is over a quarter of an hour after his money is gone", async () => {
    for (const minutes of [1, 2, 50]) for (let i = 0; i < 6; i++) { const e = feed("wp"); is[at(e)] = BAD; await pass([e], minutes * MIN); is[at(e)] = GOOD; await pass([e], 2 * HOUR); expect(isHeld(e)).toBe(false); } expect(said).toEqual([]);
    const e = feed("wp"); is[at(e)] = BAD; await pass([e], 90 * MIN); expect(isHeld(e)).toBe(true); is[at(e)] = GOOD; await pass([e], 16 * MIN); expect(isHeld(e)).toBe(false); expect(said).toHaveLength(2); expect(said[1]).toContain("new_positions=back");
  });
  it("money that is there only for a part of the time: some look finds it gone, and the hour starts again", async () => {
    // nobody can know when the next look is: he comes for 2 minutes of every 8. Twenty tries of six hours each
    let paused = 0; for (let i = 0; i < 20; i++) { const e = feed("wp"); for (let m = 0; m < 360; m++) { is[at(e)] = m % 8 < 2 ? BAD : GOOD; await pass([e], MIN); if (isHeld(e)) { paused++; break; } } } expect(paused).toBeLessThan(3);
  });
  it("the next look is at a moment that nobody can tell", async () => { const gaps = new Set<number>(); for (let i = 0; i < 40; i++) { const e = feed("wp"); is[at(e)] = BAD; await look([e]); const from = now, k = asked.length; while (asked.length === k) await pass([e], MIN); gaps.add((now - from) / MIN); } expect(Math.min(...gaps)).toBeGreaterThanOrEqual(5); expect(Math.max(...gaps)).toBeLessThanOrEqual(16); expect(gaps.size).toBeGreaterThan(5); });
  it("the hour counts from the first bad look, however far apart they are: the second, a quiet night later, pauses; one good look between them, and it starts again", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await look([e]); now += 59 * MIN; await look([e]); expect(isHeld(e)).toBe(false); now += 9 * HOUR; await look([e]); expect(isHeld(e)).toBe(true); now += 9 * HOUR; await look([e]); expect(isHeld(e), "a pause goes on until a good look").toBe(true);
    const b = feed("wp"); is[at(b)] = BAD; await look([b]); now += 50 * MIN; is[at(b)] = GOOD; await look([b]); now += 50 * MIN; is[at(b)] = BAD; await look([b]); expect(isHeld(b)).toBe(false); now += 59 * MIN; await look([b]); expect(isHeld(b)).toBe(false); now += 16 * MIN; await look([b]); expect(isHeld(b)).toBe(true);
  });
  it("a look that fails changes nothing, in either direction, and is repeated", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await pass([e], 30 * MIN); const k = asked.length; is[at(e)] = new Error("no node"); await pass([e], 16 * MIN); expect(asked.length).toBeGreaterThan(k); expect(isHeld(e)).toBe(false); await pass([e], 3 * HOUR); expect(isHeld(e), "only bad ones count").toBe(false);
    is[at(e)] = BAD; await pass([e], 80 * MIN); expect(isHeld(e)).toBe(true); is[at(e)] = new Error("no node"); await pass([e], 3 * HOUR); expect(isHeld(e)).toBe(true); expect(said).toHaveLength(1);
  });
  it("a look that fails between two bad ones leaves the first of them standing: the hour goes on", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await look([e]); is[at(e)] = new Error("no node"); await pass([e], 61 * MIN); expect(isHeld(e)).toBe(false); is[at(e)] = BAD; await pass([e], 6 * MIN); expect(isHeld(e)).toBe(true);
  });
  it("with the owners as they are read: a good answer carries a feed for six hours at most, and not at another price or depth; the pool itself is asked every ten minutes", async () => {
    const e = feed("ps"), lp = key(), program = Object.entries(POOL_PROGRAMS).find(([, p]) => p.dex === "ps")![0], b64 = (d: Buffer) => [d.toString("base64"), "base64"]; let up = true, looks = 0, sights = 0; resetOwners(); vi.spyOn(Date, "now").mockImplementation(() => now);
    const pool = Buffer.alloc(300), mint = Buffer.alloc(82), one = Buffer.alloc(165), shares = (issued: bigint, left: bigint) => { pool.writeBigUInt64LE(issued, 203); mint.writeBigUInt64LE(left, 36); }; new PublicKey(lp).toBuffer().copy(pool, 107); new PublicKey(key()).toBuffer().copy(one, 32); shares(100_000n, 1_000n);
    vi.stubGlobal("fetch", async (_: unknown, i: { body: string }) => {
      if (!up) return new Response("", { status: 500 }); const { method, params } = JSON.parse(i.body), at_ = params[0][0]; if (method === "getTokenLargestAccounts") looks++; if (at_ === at(e) && params[0].length > 1) sights++;
      return new Response(JSON.stringify({ result: { value: method === "getTokenLargestAccounts" ? [{ address: key(), amount: String(mint.readBigUInt64LE(36)) }] : params[0].map((k: string) => (k === at(e) ? { owner: program, data: b64(pool) } : { owner: key(), data: b64(k === lp ? mint : one) })) } }));
    });
    try {
      const visit = async (ms: number) => { for (const end = now + ms; now < end;) { now += MIN; await watchOwners([e], undefined, () => now); } };
      await visit(MIN); expect([looks, sights], "the pool before and after").toEqual([1, 2]); await visit(OWNERS_MS - 2 * MIN); expect(looks).toBe(1); expect(sights).toBe(37); await visit(12 * MIN); expect(looks).toBe(2);
      // one wallet puts in as many again: now it has half, and ten minutes later the watch knows
      shares(200_000n, 190_000n); await visit(STILL_MS); expect(looks).toBe(3); expect(isHeld(e)).toBe(false); await visit(80 * MIN); expect(isHeld(e)).toBe(true);
      up = false; await visit(OWNERS_MS); expect(isHeld(e)).toBe(true); up = true; shares(200_000n, 1_000n); await visit(16 * MIN); expect(isHeld(e)).toBe(false);
    } finally { vi.unstubAllGlobals(); resetOwners(); }
  });
  it("what one server instance has paused, a new one pauses at its first bad look. The store away, or none: each by itself. A good look says so to the others", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://store.test"); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t");
    try {
      const e = feed("wp"); is[at(e)] = BAD; await pass([e], 80 * MIN); expect(isHeld(e)).toBe(true); expect([...h.store.keys()]).toEqual([expect.stringContaining(at(e))]); expect(h.ttl).toBeGreaterThan((2 * AGAIN_MS[1]) / 1000);
      resetWatch(); await look([e]); expect(isHeld(e)).toBe(true); resetWatch(); is[at(e)] = GOOD; await look([e]); expect(isHeld(e), "its own look has to be bad too").toBe(false);
      is[at(e)] = BAD; resetWatch(); h.away = true; await look([e]); expect(isHeld(e)).toBe(false); await pass([e], 80 * MIN); expect(isHeld(e)).toBe(true); h.away = false; is[at(e)] = GOOD; await pass([e], 16 * MIN); expect(h.store.size).toBe(0);
      // paused by another one's word and a bad look of its own; then the store is away: it stays paused, though its own hour is not over
      const o = feed("wp"); h.store.set(`lean:pool-held:${at(o)}`, 1); is[at(o)] = BAD; await look([o]); expect(isHeld(o)).toBe(true); h.away = true; await pass([o], 20 * MIN); expect(isHeld(o)).toBe(true);
    } finally { vi.unstubAllEnvs(); h.away = false; h.store.clear(); }
  });
  it("a good look takes back what another instance has said, also when that one is gone: the next bad look begins an hour of its own", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://store.test"); vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "t");
    try {
      const e = feed("wp"); is[at(e)] = BAD; await pass([e], 80 * MIN); expect(isHeld(e)).toBe(true); resetWatch(); is[at(e)] = GOOD; now += 5 * MIN; await look([e]); expect(h.store.size).toBe(0);
      is[at(e)] = BAD; await pass([e], 50 * MIN); expect(isHeld(e)).toBe(false); await pass([e], 40 * MIN); expect(isHeld(e)).toBe(true);
    } finally { vi.unstubAllEnvs(); h.store.clear(); }
  });
  it("a node that has no look for a day: we are told once, nothing is held, and it is over with the next answer", async () => {
    const e = feed("wp"); await look([e]); is[at(e)] = new Error("no node"); await pass([e], 23 * HOUR, 5 * MIN); expect(said).toEqual([]); await pass([e], 11 * HOUR, 5 * MIN); expect(isHeld(e)).toBe(false); expect(said).toEqual([expect.stringMatching(new RegExp(`ALERT kind=pool_owners_unread feed=${e.f} token=TKN`))]);
    is[at(e)] = GOOD; await pass([e], 11 * MIN); is[at(e)] = new Error("no node"); await pass([e], 6 * HOUR, 5 * MIN); expect(said).toHaveLength(1);
  });
  it("a day without a visitor is no day without an answer, also for more pools than one round looks at", async () => {
    const many = Array.from({ length: 30 }, () => feed("wp")); for (let i = 0; i < 3; i++) await look(many); now += 25 * HOUR; await look(many); const wait = [expect.stringMatching(/^\[lean-feeds\] ALERT kind=pool_owners_waiting pools=18 of=30 no look for 1500 min/)]; expect(said, "no word of a node that does not answer").toEqual(wait); const e = many[0]!; is[at(e)] = new Error("no node"); await pass(many, 2 * HOUR); expect(said).toEqual(wait);
  });
  it("the lower line: a pool that a new feed could not use, but an old one keeps, is not held", async () => {
    const e = feed("wp"), x = feed("wp"); is[at(e)] = { one: 0.34, three: 0.11 }; is[at(x)] = { one: 0.6, three: 0.09 }; await pass([e, x], 80 * MIN); expect([isHeld(e), isHeld(x)]).toEqual([false, true]);
  });
  it("three pools: two good ones carry the feed, one does not. Two pools: both are needed", async () => {
    const e = feed("wp", "m2", "rc"), two = feed("wp", "m2"); is[at(e)] = BAD; is[at(two)] = BAD; await pass([e, two], 80 * MIN); expect([isHeld(e), isHeld(two)]).toEqual([false, true]);
    is[at(e, 1)] = BAD; await pass([e, two], 90 * MIN); expect(isHeld(e)).toBe(true);
  });
  it("a pool that we let in by name is not looked at and never pauses its feed; the same pool under another token is, and so is another pool of that token", async () => {
    const [[mint, pools]] = Object.entries(namedPools()) as [[string, string[]]], on = (m: string, ...p: string[]): FeedEvent => ({ f: key(), m, s: "TKN", p: p.map((x) => ["wp", x, "SOL"]) }) as unknown as FeedEvent, ours = on(mint, ...pools), theirs = on(key(), pools[0]!), other = on(mint, key());
    is[pools[0]!] = is[pools[1]!] = is[at(other)] = BAD; await pass([ours], 80 * MIN); expect(asked).toEqual([]); expect(isHeld(ours)).toBe(false); await pass([ours, theirs, other], 80 * MIN); expect([ours, theirs, other].map(isHeld)).toEqual([false, true, true]);
    h.feeds = [ours, other].map((event) => ({ event, createdAt: 1 })); const k = () => Keypair.generate().publicKey, list = (await feedListJson({} as never, { program: k(), set: k() } as never)) as { feeds: { held?: boolean; oneOwner?: boolean }[] };
    expect(list.feeds.map((f) => [f.held, f.oneOwner])).toEqual([[undefined, true], [true, undefined]]);
  });
  it("a pool kind that no feed is made from any more is not asked about, and does not hold a feed", async () => {
    const e = feed("md"); await look([e]); expect(asked).toEqual([]); expect(isHeld(e)).toBe(false);
  });
  it("one round at a time, a dozen pools a round, and all have their turn", async () => {
    const many = Array.from({ length: 30 }, () => feed("wp")); await Promise.all([look(many), look(many)]); expect(asked).toHaveLength(12);
    await look(many); await look(many); await look(many); expect(new Set(asked.map(([p]) => p)).size).toBe(30); expect(asked).toHaveLength(30);
  });
  it("few visits, more pools than a round has room for: those who have waited longest are next, and none is left out", async () => {
    for (const each of [11, 20, 29]) { resetWatch(); const many = Array.from({ length: 26 }, () => feed("wp")); await pass(many, 2 * HOUR, each * MIN); for (const e of many.slice(12)) is[at(e)] = BAD; asked = []; await pass(many, 3 * each * MIN, each * MIN); expect(new Set(asked.map(([p]) => p)).size).toBe(26); }
  });
  it("... and one that can be emptied is paused among so many, however few the visits; the good ones have their turn all the same", async () => {
    for (const each of [16, 20, 29, 35]) { resetWatch(); said = []; const many = Array.from({ length: 34 }, () => feed("wp")), bad = [many[3]!, many[20]!, many[33]!]; await pass(many, 2 * HOUR, each * MIN); for (const e of bad) is[at(e)] = BAD; await pass(many, 6 * HOUR, each * MIN); expect(many.filter(isHeld)).toEqual(bad); expect(said.filter((x) => x.includes("new_positions=paused"))).toHaveLength(3); expect(said.some((x) => x.includes("kind=pool_owners_waiting"))).toBe(each === 35); asked = []; await pass(many, 5 * each * MIN, each * MIN); expect(new Set(asked.map(([p]) => p)).size).toBe(34); }
  });
  it("a pool that has had no look for an hour: we are told, once, and again only after all had theirs", async () => {
    const waiting = () => said.filter((x) => x.includes("kind=pool_owners_waiting")).length, many = Array.from({ length: 13 }, () => feed("wp")), few = many.slice(0, 12);
    await pass(many, 5 * HOUR); expect(waiting()).toBe(0); // a visit each minute has room for all
    for (let i = 0; i < 4; i++) { now += 61 * MIN; await look(many); expect(waiting()).toBe(1); } await pass(many, 5 * MIN); expect(waiting()).toBe(1); now += 61 * MIN; await look(many); expect(waiting()).toBe(2);
    resetWatch(); said = []; for (let i = 0; i < 4; i++) { now += 61 * MIN; await look(few); } expect(waiting(), "a round has room for twelve").toBe(0);
  });
  it("live devnet markets kept open by name (PENGU, CARDS, NEET) are never paused on devnet", async () => {
    const pengu = { f: key(), m: "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv", s: "PENGU", p: [["wp", "FAqh648xeeaTqL7du49sztp9nfj5PjRQrfvaMccyd9cz", "SOL"], ["ps", "9qKxzRejsV6Bp2zkefXWCbGvg61c3hHei7ShXJ4FythA", "SOL"]] } as unknown as FeedEvent;
    const cards = { f: key(), m: "CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp", s: "CARDS", p: [["rl", "HnhpJPJgBG2KwniMTNW8cVBHvk1hFog3RC3kjnyc23tD", "USDC"]] } as unknown as FeedEvent;
    const neet = { f: key(), m: "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump", s: "NEET", p: [["ps", "5wNu5QhdpRGrL37ffcd6TMMqZugQgxwafgz477rShtHy", "SOL"], ["rl", "4AnR1SU1eF2YMadkdkXoQqdf5Hc368nforDGbCiDTVw7", "USDC"]] } as unknown as FeedEvent;
    is["FAqh648xeeaTqL7du49sztp9nfj5PjRQrfvaMccyd9cz"] = is["9qKxzRejsV6Bp2zkefXWCbGvg61c3hHei7ShXJ4FythA"] = is["HnhpJPJgBG2KwniMTNW8cVBHvk1hFog3RC3kjnyc23tD"] = is["4AnR1SU1eF2YMadkdkXoQqdf5Hc368nforDGbCiDTVw7"] = BAD;
    is["5wNu5QhdpRGrL37ffcd6TMMqZugQgxwafgz477rShtHy"] = GOOD;
    await pass([pengu, cards, neet], 80 * MIN);
    expect([pengu, cards, neet].map(isHeld)).toEqual([false, false, false]);
  });
  it("the feed list says it, for that feed alone", async () => {
    const e = feed("wp"), ok = feed("wp"); is[at(e)] = BAD; await pass([e, ok], 80 * MIN); h.feeds = [e, ok].map((event) => ({ event, createdAt: 1 }));
    const k = () => Keypair.generate().publicKey, list = (await feedListJson({} as never, { program: k(), set: k() } as never)) as { feeds: { held?: boolean }[] };
    expect(list.feeds.map((f) => f.held)).toEqual([true, undefined]);
  });
});
