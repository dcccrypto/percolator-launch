// @vitest-environment node
/** What a page shows from its own file while the live list is on its way.  */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fileConnection, firstLook } from "@/lib/engine/first-look";
import { readsOf, sharedRead } from "@/lib/engine/poll";
import { MAX_TOTAL_AGE_MS, rpcKey, type Snapshot } from "@/lib/engine/snapshot";
import { __setEngineForTest } from "@/lib/engine/config";
import { Connection, PublicKey } from "@solana/web3.js";
import { buildSnapshot } from "@/lib/engine/snapshot-build";
import { feedListJson } from "@/lib/feeds/list-json";
import { feedsFor, resetFeedCache } from "@/lib/feeds/client";

const setBoot = (b: unknown) => { vi.stubGlobal("window", { __LEAN_BOOT__: b }); };
const file = (entries: Record<string, unknown>, at = Date.now()): Snapshot => ({ v: 1, at, entries });
afterEach(() => vi.unstubAllGlobals());

describe("the page's own file", () => {
  it("answers what it holds, and what it does not hold is refused: the network is never asked", async () => {
    const net = vi.fn(); vi.stubGlobal("fetch", net);
    const c = fileConnection(file({ [rpcKey("getSlot", [{ commitment: "confirmed" }])]: 7 }));
    expect(await c.getSlot("confirmed")).toBe(7); await expect(c.getGenesisHash()).rejects.toThrow("not in the page file"); expect(net).not.toHaveBeenCalled();
  });
  it("its scans are never taken for live ones by the reads an order is made from", async () => {
    const c = fileConnection(file({})), live = {}; expect(readsOf(c)).not.toBe(readsOf(live));
    await sharedRead(`${readsOf(c)}gpa:x`, 60_000, async () => "file"); expect(await sharedRead(`${readsOf(live)}gpa:x`, 60_000, async () => "live")).toBe("live");
  });
  it("no file, a broken one, an old one, one with holes: nothing is shown from it", async () => {
    for (const snap of [undefined, Promise.resolve({ v: 9 }), Promise.reject(new Error("x")), Promise.resolve(file({}, Date.now() - MAX_TOTAL_AGE_MS)), Promise.resolve(file({}))]) { setBoot({ snap }); expect(await firstLook({})).toBeNull(); }
  });
  it("the token markets come with the file: its own list of price feeds goes with its reads, and never with live ones", async () => {
    const feed = { feed: "4Fqp7hm2voyEWo8RZHgCPRiyBsCmynyfCZCk5vtbMnYz", mint: "9BB6NFEcjBCtnNLFko2FqVQBq8HHM13kCyYcdQbgpump", symbol: "F", displaySymbol: "1000F", unitExp: -9, tier: "A", flags: ["copycat", "x"] }, net = vi.fn(async () => new Response("{}", { status: 503 })); vi.stubGlobal("fetch", net);
    const c = fileConnection({ ...file({}), feeds: { program: "p", set: "s", feeds: [feed] } }); expect((await feedsFor(c))!.feeds).toEqual([{ ...feed, flags: ["copycat"] }]); expect(await feedsFor(fileConnection(file({})))).toBeNull(); expect(net).not.toHaveBeenCalled();
    resetFeedCache(); await feedsFor({}); expect(net).toHaveBeenCalledTimes(1);
  });
  // LOOK_RPC + LOOK_MANIFEST: builds the file as the server does and looks at it as the page does
  it.skipIf(!process.env.LOOK_RPC)("a file of the real chain gives the token markets, and says that the wallet's part is not known", async () => {
    __setEngineForTest("lean"); const { LOOK_RPC, LOOK_MANIFEST } = process.env, manifest = JSON.parse(readFileSync(LOOK_MANIFEST!, "utf8")), plain = new Connection(LOOK_RPC!, "confirmed");
    const ids = { program: new PublicKey(manifest.programs.push_feed.id), set: new PublicKey(manifest.singletons.pushSet) }, t0 = performance.now();
    const snap = await buildSnapshot({ manifest, connect: (w) => new Connection(LOOK_RPC!, { commitment: "confirmed", fetch: w(fetch) as never }), feeds: () => feedListJson(plain, ids) }), t1 = performance.now();
    const net = vi.fn(); vi.stubGlobal("fetch", net); setBoot({ snap: Promise.resolve(JSON.parse(JSON.stringify(snap))) }); const l = await firstLook(manifest);
    console.info(`file ${JSON.stringify(snap).length} B in ${Math.round(t1 - t0)} ms; ${l?.length} markets in ${Math.round(performance.now() - t1)} ms: ${l?.map((x) => `${x.asset} ${x.markPrice}`).join(", ")}`);
    expect(l!.length).toBeGreaterThan(5); expect(l!.every((x) => x.walletUnknown && !("seat" in x) && x.position === null && (!x.bySeat || !!x.limits))).toBe(true); expect(net).not.toHaveBeenCalled();
  }, 60_000);
});
