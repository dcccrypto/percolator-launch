// @vitest-environment node
/** Final review, pack B, 2 and 6: a few addresses do not use up the new feeds of an hour, and whoever cannot have one hears it with the quote, before paying for it. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { QUOTE_LOOK_MS, registerFeed, resetRegistrar, type Deps } from "@/lib/feeds/registrar";
import { RULES, type RuleConfig } from "@/lib/feeds/rules";
import { TICKET_SIZE } from "@/lib/feeds/pushfeed";
import { Chain, HOUR, NOW, World } from "../feeds/world";

let w: World, c: Chain, t = NOW;
beforeEach(() => { vi.spyOn(console, "error").mockImplementation(() => {}); resetCollectCache(); resetFeedLog(); resetRegistrar(); w = new World(); c = new Chain(); t = NOW; c.now = () => t; });
const deps = (cfg?: RuleConfig): Deps => ({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => t, ...(cfg ? { cfg } : {}) });
const quote = (mint: string, ip: string, cfg?: RuleConfig) => registerFeed(deps(cfg), mint, ip, true);
const pays = (mint: string, ip: string, cfg?: RuleConfig) => { c.fund(mint); return registerFeed(deps(cfg), mint, ip); };
const fresh = () => w.add().mint;
const D = RULES.devnet;

describe("the new feeds of an hour", () => {
  it("five addresses that take all they get leave room; a creator from a sixth is told yes and gets the feed", async () => {
    const got: number[] = [];
    for (let a = 0; a < 5; a++) { let n = 0; for (let i = 0; i < D.perIpPerHour; i++) if ((await pays(fresh(), `5.5.5.${a}`)).status === "created") n++; got.push(n); }
    expect(got).toEqual([5, 5, 2, 1, 1]);
    const mint = fresh();
    expect((await quote(mint, "9.9.9.9")).status).toBe("unfunded");
    expect((await pays(mint, "9.9.9.9")).status).toBe("created");
  }, 60_000);
  it("an address that is over its share hears it with the quote; the next hour it can again", async () => {
    for (let i = 0; i < D.perIpPerHour; i++) await pays(fresh(), "a");
    expect(await quote(fresh(), "a")).toMatchObject({ status: "limited", error: `You can start ${D.perIpPerHour} price feeds an hour.` });
    for (let i = D.perIpPerHour; i < D.oneEachFrom; i++) await pays(fresh(), `x${i}`);
    expect(await quote(fresh(), "x5")).toMatchObject({ status: "limited", error: expect.stringContaining("each visitor can start one") });
    expect((await quote(fresh(), "new")).status).toBe("unfunded");
    t += HOUR;
    expect((await quote(fresh(), "x5")).status).toBe("unfunded");
  });
  it("a full hour is said before anybody pays, with the time until the next one; nothing is sent for it", async () => {
    const cfg = { ...D, globalPerHour: 3, oneEachFrom: 3 };
    for (let i = 0; i < 3; i++) expect((await pays(fresh(), `x${i}`, cfg)).status).toBe("created");
    const mint = fresh();
    expect(await quote(mint, "new", cfg)).toMatchObject({ status: "limited", retryAfterSec: 55 * 60 });
    expect(c.sent).toHaveLength(3);
    t += 55 * 60_000 + 31_000;
    expect((await quote(mint, "new", cfg)).status).toBe("unfunded");
  });
  it("a sleeping feed that could not be woken now says so too", async () => {
    const mint = fresh(); await pays(mint, "a"); t += 2 * HOUR;
    expect((await quote(mint, "b")).status).toBe("asleep");
    const cfg = { ...D, wakesPerHour: 1 }, other = fresh(); await pays(other, "a"); t += 2 * HOUR;
    expect((await pays(other, "a", cfg)).status).toBe("woken");
    expect((await quote(mint, "b", cfg)).status).toBe("limited");
  });
});

describe("the admin key's floor", () => {
  const cost = 4 * (TICKET_SIZE + 128) * 6_960 + 10_000;
  it("a key that would fall under it makes nothing, and the quote says so instead of asking for the rent", async () => {
    c.balance = D.minAdminLamports + cost - 1;
    const mint = fresh(), says = { status: "unavailable", error: expect.stringContaining("not working right now") };
    expect(await quote(mint, "a")).toMatchObject(says);
    expect(await pays(mint, "a")).toMatchObject(says);
    expect([c.sent.length, c.spent]).toEqual([0, 0]);
    c.balance++; t += QUOTE_LOOK_MS;
    expect((await quote(mint, "a")).status).toBe("unfunded");
    expect((await pays(mint, "a")).status).toBe("created");
  });
});

describe("asking stays cheap", () => {
  it("quotes of the same seconds share one look at the chain, and a start ends it", async () => {
    const look = vi.spyOn(c.conn, "getBalance"), mints = Array.from({ length: 6 }, fresh);
    await Promise.all(mints.map((m, i) => quote(m, `v${i}`)));
    expect(look).toHaveBeenCalledTimes(1);
    t += QUOTE_LOOK_MS; await quote(mints[0]!, "v0"); expect(look).toHaveBeenCalledTimes(2);
    await pays(mints[1]!, "v1"); look.mockClear(); await quote(mints[2]!, "v2"); expect(look).toHaveBeenCalledTimes(1);
  });
  it("a look that failed is not kept", async () => {
    const mint = fresh(), real = c.conn.getBalance.bind(c.conn);
    c.conn.getBalance = (async () => { throw new Error("rpc"); }) as never;
    await expect(quote(mint, "a")).rejects.toThrow("rpc");
    c.conn.getBalance = real as never;
    expect((await quote(mint, "a")).status).toBe("unfunded");
  });
});
