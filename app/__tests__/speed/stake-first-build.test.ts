// @vitest-environment node
/** buildFunds (/stake's first picture, server side): what it takes from the page file, what it says of its age, and when it gives nothing */
import { beforeEach, expect, it, vi } from "vitest";
import { Connection, Keypair } from "@solana/web3.js";

const s = vi.hoisted(() => ({ incomplete: false, none: false, unread: 0, markets: [] as unknown[] }));
const address = Keypair.generate().publicKey;
let conn: object | undefined;
vi.mock("@/lib/engine/loader", () => ({ createEngineAdapter: async () => ({ info: async () => {} }) }));
vi.mock("@/lib/engine/addons/loader", () => ({ createAddonsContext: async (conn: Connection) => ({ ctx: { conn } }) }));
vi.mock("@/lib/engine/addons/views/read", async (orig) => ({ ...(await orig<object>()), listIncomplete: () => s.incomplete, visibleItems: (x: unknown) => x, readMarketItems: async (ctx: { conn: object }) => (conn = ctx.conn, [{ address, asset: "SOL", label: "SOL", status: 0, trading: null, coreState: {} }]) }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async (_c: unknown, markets: unknown[]) => { s.markets = markets; return { funds: s.none ? [] : [{ market: address, money: 5_000_000n, shareBps: 2_500n, shut: null }], unread: s.unread }; } }));
vi.mock("@/lib/engine/addons/views/market-order", async (orig) => ({ ...(await orig<object>()), isOver: () => false }));
import { buildFunds } from "@/lib/engine/stake-first";
import { ownFeeds } from "@/lib/engine/poll";

const connect = (wrap: (f: typeof fetch) => typeof fetch) => new Connection("http://rpc.test", { fetch: wrap((async () => new Response("{}", { status: 500 })) as typeof fetch) as never });
const list = { feeds: [] };
const build = (base?: { v: 1; at: number; entries: Record<string, unknown>; feeds?: Record<string, unknown> }, feeds: () => Promise<Record<string, unknown> | null> = async () => list) => buildFunds({ connect, manifest: {}, base, feeds, now: () => 100_000 });
beforeEach(() => { s.incomplete = false; s.none = false; s.unread = 0; });

it("the funds of the visitor's markets, as rows", async () => {
  expect(await build()).toEqual({ v: 1, at: 100_000, funds: [{ k: address.toBase58(), n: "SOL", m: "$5.00", s: "25%" }], away: 0, more: 0 });
  expect(s.markets).toEqual([address]);
});
it("built on the page file of a moment ago, it says that file's time: never younger than its oldest read", async () => {
  expect((await build({ v: 1, at: 91_000, entries: {} })).at).toBe(91_000);
});
it("a market list short of markets gives no picture", async () => { s.incomplete = true; await expect(build()).rejects.toThrow("incomplete read"); });
it("funds that could not be read are said", async () => { s.unread = 1; expect(await build()).toMatchObject({ unread: true }); });
// without the list of price feeds every market on such a feed is left out of the market list, and the picture would lack it without saying so
it("with no page file to take it from, the list of price feeds is asked for and goes with the reads", async () => {
  await build(); expect(ownFeeds(conn!)).toEqual(list);
  await build({ v: 1, at: 91_000, entries: {} }); expect(ownFeeds(conn!)).toEqual(list);
});
it("the list that came with the page file is not asked for again", async () => {
  const feeds = vi.fn(async () => list);
  await build({ v: 1, at: 91_000, entries: {}, feeds: { feeds: [], from: "file" } }, feeds);
  expect(ownFeeds(conn!)).toEqual({ feeds: [], from: "file" }); expect(feeds).not.toHaveBeenCalled();
});
it("a list of price feeds that can not be read gives no picture", async () => {
  await expect(build(undefined, async () => null)).rejects.toThrow("incomplete read");
  await expect(build(undefined, async () => { throw new Error("429"); })).rejects.toThrow("incomplete read");
});
it("no row to show gives no picture: the page itself says when there is none", async () => {
  s.markets = []; s.none = true;
  await expect(build()).rejects.toThrow("incomplete read");
});
