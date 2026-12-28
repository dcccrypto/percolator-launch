// @vitest-environment node
// Khubair, 27 Dec: a running market whose pool falls under the owner rule takes no new positions on the page, can always be closed, and we are told. No market is ended for it
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { POOL_PROGRAMS } from "@/lib/feeds/collect";
import { feedListJson } from "@/lib/feeds/list-json";
import { HELD_LOOK_MS, isHeld, resetWatch, SECOND_LOOK_MS, watchOwners } from "@/lib/feeds/owners-watch";
import { OWNERS_MS, resetOwners } from "@/lib/feeds/owners";
import type { Stays } from "@/lib/feeds/rules";
import type { FeedEvent } from "@/lib/feeds/user-policy";
import { key } from "./world";

const h = vi.hoisted(() => ({ feeds: [] as { event: unknown; createdAt: number }[] }));
vi.mock("@/lib/feeds/feed-log", async (o) => ({ ...(await o<object>()), readFeedLog: async () => h.feeds, seenFeeds: () => h.feeds, unreadFeeds: () => [], feedLogComplete: () => true }));

const GOOD: Stays = { one: 0.7, three: 0.4 }, BAD: Stays = { one: 0.07, three: 0.02 }, MIN = 60_000;
const feed = (...dex: string[]): FeedEvent => ({ f: key(), m: key(), s: "TKN", p: dex.map((d) => [d, key(), "SOL"]) }) as unknown as FeedEvent;
const at = (e: FeedEvent, i = 0): string => e.p[i]![1];
let now = 0, is: Record<string, Stays | Error> = {}, asked: [string, number][] = [], said: string[] = [];
const look = (feeds: FeedEvent[]) => watchOwners(feeds, async (p, most) => { asked.push([p, most]); const s = is[p] ?? GOOD; if (s instanceof Error) throw s; return s; }, () => now);
beforeEach(() => { resetWatch(); now = 1_000_000; is = {}; asked = []; said = []; vi.spyOn(console, "error").mockImplementation((x: unknown) => { said.push(String(x)); }); });
afterEach(() => vi.restoreAllMocks());

describe("the pools of the feeds that run", () => {
  it("one bad look is not enough; the second, a minute later and read anew, stops new positions and tells us once", async () => {
    const e = feed("wp"); is[at(e)] = BAD;
    await look([e]); expect(isHeld(e)).toBe(false); expect(said).toEqual([]);
    now += SECOND_LOOK_MS - 1; await look([e]); expect(asked).toHaveLength(1);
    now += 1; await look([e]); expect(asked).toHaveLength(2); expect(asked[1]![1]).toBeLessThan(SECOND_LOOK_MS); // the answer kept from the first look would say the same again
    expect(isHeld(e)).toBe(true); expect(said).toEqual([expect.stringMatching(new RegExp(`ALERT kind=pool_owners feed=${e.f} token=TKN new_positions=paused ${at(e).slice(0, 6)}:7/2$`))]);
    now += HELD_LOOK_MS; await look([e]); expect(asked).toHaveLength(3); expect(isHeld(e)).toBe(true); expect(said).toHaveLength(1);
  });
  it("a good look between two bad ones starts the count again", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await look([e]); is[at(e)] = GOOD; now += SECOND_LOOK_MS; await look([e]); is[at(e)] = BAD; now += OWNERS_MS; await look([e]); expect(asked).toHaveLength(3); expect(isHeld(e)).toBe(false);
  });
  it("comes back by itself with the first good look, and says so", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await look([e]); now += SECOND_LOOK_MS; await look([e]); is[at(e)] = GOOD; now += HELD_LOOK_MS; await look([e]);
    expect(isHeld(e)).toBe(false); expect(said).toHaveLength(2); expect(said[1]).toContain("new_positions=back");
  });
  it("a look that fails changes nothing, in either direction, and is repeated", async () => {
    const e = feed("wp"); is[at(e)] = BAD; await look([e]); is[at(e)] = new Error("no node"); now += SECOND_LOOK_MS; await look([e]); expect(isHeld(e)).toBe(false);
    is[at(e)] = BAD; now += 5 * MIN; await look([e]); expect(isHeld(e)).toBe(true);
    is[at(e)] = new Error("no node"); now += HELD_LOOK_MS; await look([e]); expect(isHeld(e)).toBe(true); expect(said).toHaveLength(1);
  });
  it("a look that fails is not answered with the bad one from before it: one bad look and a silent node hold nobody", async () => {
    const e = feed("ps"), lp = key(), program = Object.entries(POOL_PROGRAMS).find(([, p]) => p.dex === "ps")![0], b64 = (d: Buffer) => [d.toString("base64"), "base64"]; let up = true; resetOwners(); vi.spyOn(Date, "now").mockImplementation(() => now);
    const pool = Buffer.alloc(300), mint = Buffer.alloc(82), one = Buffer.alloc(165); new PublicKey(lp).toBuffer().copy(pool, 107); pool.writeBigUInt64LE(1_000n, 203); mint.writeBigUInt64LE(1_000n, 36); new PublicKey(key()).toBuffer().copy(one, 32);
    vi.stubGlobal("fetch", async (_: unknown, i: { body: string }) => {
      if (!up) return new Response("", { status: 500 }); const { method, params } = JSON.parse(i.body), at_ = params[0][0];
      return new Response(JSON.stringify({ result: { value: method === "getTokenLargestAccounts" ? [{ address: key(), amount: String(mint.readBigUInt64LE(36)) }] : [at_ === at(e) ? { owner: program, data: b64(pool) } : { owner: key(), data: b64(at_ === lp ? mint : one) }] } }));
    });
    try {
      const real = () => watchOwners([e], undefined, () => now); await real(); expect(isHeld(e)).toBe(false); up = false; now += SECOND_LOOK_MS; await real(); expect(isHeld(e)).toBe(false); now += 5 * MIN; await real(); expect(isHeld(e)).toBe(false);
      up = true; now += 5 * MIN; await real(); expect(isHeld(e)).toBe(true);
      // nor is an old good one taken for a look: it is repeated in five minutes, not in six hours
      mint.writeBigUInt64LE(10n, 36); now += HELD_LOOK_MS; await real(); expect(isHeld(e)).toBe(false); up = false; now += OWNERS_MS; await real(); up = true; mint.writeBigUInt64LE(1_000n, 36); now += 5 * MIN; await real(); now += SECOND_LOOK_MS; await real(); expect(isHeld(e)).toBe(true);
    } finally { vi.unstubAllGlobals(); resetOwners(); }
  });
  it("every look is a new one: a kept answer, good or bad, neither carries a feed for six hours nor holds it", async () => { const e = feed("wp"); await look([e]); now += OWNERS_MS; await look([e]); expect(asked.map(([, most]) => most < SECOND_LOOK_MS)).toEqual([true, true]); });
  it("a node that has no look for a day: we are told once, nothing is held, and it is over with the next answer", async () => {
    const e = feed("wp"); await look([e]); is[at(e)] = new Error("no node"); for (let i = 0; i < 400; i++) { now += 5 * MIN; await look([e]); } expect(isHeld(e)).toBe(false); expect(said).toEqual([expect.stringMatching(new RegExp(`ALERT kind=pool_owners_unread feed=${e.f} token=TKN`))]);
    is[at(e)] = GOOD; now += 5 * MIN; await look([e]); is[at(e)] = new Error("no node"); now += OWNERS_MS; await look([e]); expect(said).toHaveLength(1);
  });
  it("a pool whose looks answer, for three days: nobody is told that none did, also when the last one failed", async () => {
    const e = feed("wp"); for (let i = 0; i < 12; i++) { await look([e]); now += OWNERS_MS; } expect(asked).toHaveLength(12);
    is[at(e)] = new Error("no node"); await look([e]); now += 60 * MIN; await look([e]); expect(asked).toHaveLength(14); expect(said).toEqual([]);
  });
  it("the lower line: a pool that a new feed could not use, but an old one keeps, is not held", async () => {
    const e = feed("wp"); is[at(e)] = { one: 0.34, three: 0.11 }; await look([e]); now += SECOND_LOOK_MS; await look([e]); expect(isHeld(e)).toBe(false); expect(asked).toHaveLength(1);
    const x = feed("wp"); is[at(x)] = { one: 0.6, three: 0.09 }; await look([x]); now += SECOND_LOOK_MS; await look([x]); expect(isHeld(x)).toBe(true);
  });
  it("three pools: two good ones carry the feed, one does not. Two pools: both are needed", async () => {
    const e = feed("wp", "m2", "rc"), two = feed("wp", "m2"); is[at(e)] = BAD; is[at(two)] = BAD; await look([e, two]); now += SECOND_LOOK_MS; await look([e, two]); expect([isHeld(e), isHeld(two)]).toEqual([false, true]);
    is[at(e, 1)] = BAD; now += OWNERS_MS; await look([e, two]); now += SECOND_LOOK_MS; await look([e, two]); expect(isHeld(e)).toBe(true);
  });
  it("a pool kind that no feed is made from any more is not asked about, and does not hold a feed", async () => {
    const e = feed("md"); await look([e]); expect(asked).toEqual([]); expect(isHeld(e)).toBe(false);
  });
  it("one round at a time, a dozen pools a round, and all have their turn", async () => {
    const many = Array.from({ length: 30 }, () => feed("wp")); await Promise.all([look(many), look(many)]); expect(asked).toHaveLength(12);
    await look(many); await look(many); await look(many); expect(new Set(asked.map(([p]) => p)).size).toBe(30); expect(asked).toHaveLength(30);
  });
  it("the feed list says it, for that feed alone", async () => {
    const e = feed("wp"), ok = feed("wp"); is[at(e)] = BAD; await look([e, ok]); now += SECOND_LOOK_MS; await look([e, ok]); h.feeds = [e, ok].map((event) => ({ event, createdAt: 1 }));
    const k = () => Keypair.generate().publicKey, list = (await feedListJson({} as never, { program: k(), set: k() } as never)) as { feeds: { held?: boolean }[] };
    expect(list.feeds.map((f) => f.held)).toEqual([true, undefined]);
  });
});
