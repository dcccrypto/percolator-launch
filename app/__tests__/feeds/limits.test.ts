// @vitest-environment node
/** The limits hold for all server instances together and do not depend on what an RPC node remembers of the past: they are counted from accounts. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import * as pushfeed from "@/lib/feeds/pushfeed";
import { RULES, type RuleConfig } from "@/lib/feeds/rules";
import { Chain, HOUR, NOW, World } from "./world";

type Registrar = typeof import("@/lib/feeds/registrar");
type Log = typeof import("@/lib/feeds/feed-log");
type Collect = typeof import("@/lib/feeds/collect");
interface Instance extends Registrar { log: Log; collect: Collect }
let w: World, c: Chain, t = NOW, one: Instance;
/** one more server: its own copy of every module, so nothing is shared but the chain */
const instance = async (): Promise<Instance> => {
  vi.resetModules();
  const [log, collect, reg] = [await import("@/lib/feeds/feed-log"), await import("@/lib/feeds/collect"), await import("@/lib/feeds/registrar")];
  return { ...reg, log, collect };
};
beforeEach(async () => { vi.restoreAllMocks(); w = new World(); c = new Chain(); t = NOW; c.now = () => t; one = await instance(); });
const ids = () => ({ program: c.program, set: c.set });
let visitor = 0;
const ask = (i: Instance, mint: string, cfg: RuleConfig, o: Partial<Parameters<Registrar["registerFeed"]>[0]> = {}) =>
  (c.fund(mint), i.registerFeed)({ conn: c.conn, admin: c.admin, ids: ids(), send: c.send, fetch: w.fetch, cfg, now: () => t, ...o }, mint, `ip${visitor++}`);
const status = async (...a: Parameters<typeof ask>) => (await ask(...a)).status;
const feedOf = (mint: string) => one.deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58();
const pushed = (mint: string, slot = c.slot) => c.accounts.get(feedOf(mint))!.data.writeBigUInt64LE(BigInt(slot), 24);
const list = async (i: Instance) => (await i.log.readFeedLog(c.conn, ids(), 0, t)).map((f) => f.event.m);
const rules = (o: Partial<RuleConfig>): RuleConfig => ({ ...RULES.devnet, maxAccounts: 10_000, perIpPerHour: 100, globalPerHour: 25, wakesPerHour: 1_000, ...o }) // wakes and new feeds alike, unless a test says otherwise;
/** feeds made in earlier hours, never pushed: asleep */
const asleep = async (n: number) => { const out: string[] = []; for (let i = 0; i < n; i++) { const { mint } = w.add(); out.push(mint); expect(await status(one, mint, rules({}))).toBe("created"); t += HOUR; } return out; };

describe("wakes are free, so they get a part of the hour only", () => {
  it("waking old feeds never keeps a paid new one out, on any number of servers", async () => {
    const old = await asleep(8), servers = [one, await instance()], cfg = rules({ globalPerHour: 6, wakesPerHour: 3 }), before = c.sent.length;
    const woken = (await Promise.all(old.map((m, i) => status(servers[i % 2]!, m, cfg)))).filter((x) => x === "woken").length;
    expect([woken, c.sent.length - before]).toEqual([3, 3]);
    expect(await status(one, old.find((m) => !c.sent.slice(before).some((s) => s.tx.instructions.some((i) => i.data.toString("utf8").includes(feedOf(m)))))!, cfg)).toBe("limited");
    for (let i = 0; i < 3; i++) expect(await status(servers[i % 2]!, w.add().mint, cfg)).toBe("created");
    expect(await status(one, w.add().mint, cfg)).toBe("limited");
  });
  it("an admin key that runs low wakes nothing and makes nothing, and says so before anybody pays (fb-2-feed-hour)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const [old] = await asleep(1);
    c.balance = RULES.devnet.minAdminLamports - 1;
    const before = c.sent.length;
    expect(await status(one, old!, rules({}))).toBe("unavailable");
    expect(c.sent).toHaveLength(before);
    expect(await status(one, w.add().mint, rules({}))).toBe("unavailable");
    expect(c.sent).toHaveLength(before);
  });
});

describe("several servers at the same moment", () => {
  it.each([2, 4])("%i servers with a burst each start no more than the hourly limit together", async (n) => {
    const servers = [one]; while (servers.length < n) servers.push(await instance());
    const cfg = rules({ globalPerHour: 12 });
    const res = (await Promise.all(servers.flatMap((s) => Array.from({ length: 12 }, () => status(s, w.add().mint, cfg))))).filter((s) => s === "created");
    expect(c.sent).toHaveLength(12);
    expect(res).toHaveLength(12);
    expect(await status(one, w.add().mint, cfg)).toBe("limited");
    t += HOUR;
    expect(await status(one, w.add().mint, cfg)).toBe("created"); // the next hour has its own tickets
  }, 30_000);
  it("creations and wakes on 4 servers together cannot pass the capacity", async () => {
    const old = await asleep(6), servers = [one, await instance(), await instance(), await instance()], cfg = rules({ maxFeeds: 5 });
    const before = c.sent.length;
    await Promise.all(servers.flatMap((s, i) => [...[0, 1, 2].map((k) => status(s, old[(i + k) % 6]!, cfg)), status(s, w.add().mint, cfg), status(s, w.add().mint, cfg)]));
    expect(c.sent.length - before).toBe(5);
  }, 30_000);
  it("a feed that is woken again and has its place already does not open a second one", async () => {
    const two = await instance(), cfg = rules({ maxFeeds: 3 }), old = [w.add().mint, w.add().mint];
    for (const m of old) { expect(await status(one, m, cfg)).toBe("created"); pushed(m); }
    t += 10 * 60_000; c.slot += 200; // no pusher for a while: both still have their places, and can be asked for again
    const held = () => { let open!: () => void; const gate = new Promise<void>((r) => { open = r; }); return { open, send: async (...a: Parameters<Chain["send"]>) => { await gate; return c.send(...a); } }; }, again = held(), fresh = held();
    const before = c.sent.length, all = [ask(one, old[0]!, cfg, { send: again.send })];
    await new Promise((r) => setTimeout(r, 10));
    all.push(ask(one, w.add().mint, cfg, { send: fresh.send }), ask(two, w.add().mint, cfg, { send: fresh.send })); // one place is left
    await new Promise((r) => setTimeout(r, 30)); fresh.open(); await new Promise((r) => setTimeout(r, 10)); again.open();
    expect((await Promise.all(all)).filter((x) => x.status === "created").length).toBeLessThanOrEqual(1);
    expect(c.sent.length - before).toBeLessThanOrEqual(2);
  });
  it("a node that is behind when the hour turns: the last place is not given twice", async () => {
    const two = await instance(), cfg = rules({ maxFeeds: 2 });
    t = Math.ceil(t / HOUR) * HOUR - 2_000;
    expect(await status(one, w.add().mint, cfg)).toBe("created");
    const behind = new Map(c.accounts), now = c.accounts, late = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => { c.accounts = behind as typeof now; try { return f(...a); } finally { c.accounts = now; } };
    expect(await status(one, w.add().mint, cfg)).toBe("created");
    t += 4_000; // the tickets start again, and this node does not show the second feed yet
    const conn = Object.assign(Object.create(c.conn), { getMultipleAccountsInfo: late(c.conn.getMultipleAccountsInfo), getProgramAccounts: late(c.conn.getProgramAccounts) }) as typeof c.conn;
    const { mint } = w.add();
    expect(await ask(two, mint, cfg, { conn })).toMatchObject({ status: "unavailable", error: expect.stringContaining("Try again in half a minute") });
    expect(await status(two, mint, rules({}))).toBe("created"); // with room for two hours of starts nobody waits
  });
  it("starts of the last second of an hour are still under way when the next hour's tickets open: with less room than two hours of starts the new ones wait", async () => {
    const cfg = rules({ globalPerHour: 4, maxFeeds: 7 }), two = await instance(); // one hour of starts fits, two do not
    t = Math.ceil(t / HOUR) * HOUR - 1_000;
    let open!: () => void; const gate = new Promise<void>((r) => { open = r; }), slow: Chain["send"] = async (...a) => { await gate; return c.send(...a); };
    const late = Array.from({ length: 5 }, () => status(one, w.add().mint, cfg, { send: slow }));
    await new Promise((r) => setTimeout(r, 100)); t += 2_000;
    const next = await Promise.all(Array.from({ length: 5 }, () => status(two, w.add().mint, cfg)));
    open(); await Promise.all(late);
    expect(next.every((s) => s === "unavailable")).toBe(true);
    expect(c.sent).toHaveLength(4);
    t += 31_000; expect(await status(two, w.add().mint, cfg)).toBe("created");
  });
  it("the launch numbers: at most 50 feeds without a market awake, and never more than the pushers take", () => {
    expect(2 * RULES.devnet.globalPerHour).toBeLessThanOrEqual(50);
    expect(2 * RULES.devnet.globalPerHour).toBeLessThanOrEqual(RULES.devnet.maxFeeds); expect([RULES.devnet.maxFeeds, RULES.devnet.maxAccounts]).toEqual([100, 300]);
  });
  it("losing a ticket to another server is not a failure of the chain: the next one is tried", async () => {
    const two = await instance(), cfg = rules({ globalPerHour: 2 });
    let stolen = false;
    const send = async (...a: Parameters<Chain["send"]>) => { if (!stolen) { stolen = true; expect(await status(two, w.add().mint, cfg)).toBe("created"); // with one ticket used, only the other is left for one of us
      c.accounts.set(pushfeed.deriveTicket(c.admin.publicKey, c.set, Math.floor(t / HOUR), 0).toBase58(), { owner: c.program, data: Buffer.alloc(1), lamports: 1 }); c.accounts.set(pushfeed.deriveTicket(c.admin.publicKey, c.set, Math.floor(t / HOUR), 1).toBase58(), { owner: c.program, data: Buffer.alloc(1), lamports: 1 }); }
      return c.send(...a); };
    expect(await ask(one, w.add().mint, cfg, { send })).toMatchObject({ status: "limited" });
    t += HOUR;
    expect(await status(one, w.add().mint, cfg)).toBe("created");
  });
  it("the same sleeping feed is woken once by two servers", async () => {
    const [m] = await asleep(1), two = await instance();
    const res = await Promise.all([status(one, m!, rules({})), status(two, m!, rules({}))]);
    expect(res.sort()).toEqual(["ready", "woken"]);
    expect(c.sent).toHaveLength(2);
  });
  it("a feed made by another server while this token was being checked takes the last place", async () => {
    const two = await instance(), cfg = rules({ maxFeeds: 1 }), { mint } = w.add();
    let open!: () => void; const gate = new Promise<void>((r) => { open = r; });
    const fetch = (async (u: string, i: RequestInit) => { await gate; return w.fetch(u, i); }) as typeof globalThis.fetch;
    const slow = ask(one, mint, cfg, { fetch });
    await new Promise((r) => setTimeout(r, 5));
    expect(await status(two, w.add().mint, cfg)).toBe("created");
    open();
    expect(await slow).toMatchObject({ status: "full", error: expect.stringContaining("No room for new tokens now") });
  });
  it.each([["place", { maxFeeds: 1 }, "full"], ["ticket", { globalPerHour: 1 }, "limited"]] as const)("a start whose send is still under way holds its %s", async (_n, limit, answer) => {
    let land!: () => void; const gate = new Promise<void>((r) => { land = r; }), cfg = rules(limit);
    const send = async (...a: Parameters<Chain["send"]>) => { await gate; return c.send(...a); };
    const first = ask(one, w.add().mint, cfg, { send });
    await new Promise((r) => setTimeout(r, 20));
    expect(await status(one, w.add().mint, cfg)).toBe(answer);
    land();
    expect((await first).status).toBe("created");
  });
});

describe("an RPC node that leaves out a part of the past", () => {
  const three = async () => { const m = [w.add().mint, w.add().mint, w.add().mint]; for (const x of m) await ask(one, x, rules({})); t += 10 * 60_000; return m; };
  /** the next answer to getSignaturesForAddress holds only `n` rows, and nothing says so */
  const short = (n: number, times = 1) => { const read = c.conn.getSignaturesForAddress; let left = times; c.conn.getSignaturesForAddress = (async (...a: Parameters<typeof read>) => { const all = await read(...a); return left-- > 0 ? all.slice(0, n) : all; }) as never; };
  it.each([0, 1])("a first page of %i rows is not taken for the whole log: it is read again at once", async (rows) => {
    const m = await three(), fresh = await instance();
    short(rows);
    expect((await list(fresh)).sort()).toEqual([...m].sort());
    expect(fresh.log.feedLogComplete(ids())).toBe(true);
    expect(await status(fresh, m[0]!, rules({}))).toBe("woken");
  });
  it("a node whose answers stay short for a while: the feeds it left out are found within 75 seconds", async () => {
    const m = await three(), fresh = await instance();
    vi.spyOn(console, "error").mockImplementation(() => {});
    short(1, 1 + fresh.log.REREADS);
    const got = await list(fresh);
    expect(got).toHaveLength(1);
    expect(fresh.log.unreadFeeds(ids()).sort()).toEqual(m.filter((x) => x !== got[0]).map((x) => feedOf(x)).sort()); // nothing is missing without a word
    t += 11_000;
    expect(await ask(fresh, m[0]!, rules({}))).toMatchObject({ status: "unavailable", error: expect.stringContaining("still loading") }); // it is there, and this server cannot say yet what it is for
    for (let i = 0; i < 5; i++) { t += 11_000; await list(fresh); }
    expect((await list(fresh)).sort()).toEqual([...m].sort());
    expect(fresh.log.unreadFeeds(ids())).toEqual([]);
  });
  it("a log full of junk and a feed no memo explains: one request reads at most 100 pages, and the list comes after a few", async () => {
    const m = await three(), odd = Keypair.generate().publicKey.toBase58(), copy = Buffer.from(c.accounts.get(feedOf(m[0]!))!.data);
    copy.fill(9, 72, 104); c.accounts.set(odd, { owner: c.program, data: copy, lamports: 1 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const real = c.sigs.slice(), page = Array.from({ length: 1_000 }, (_, i) => ({ ...real[0]!, signature: `j${i}`, memo: null })), fresh = await instance();
    let at = 0, calls = 0; const PAGES = 45; // a whole reading is 46 calls
    c.conn.getSignaturesForAddress = (async (_a: unknown, o: { before?: string; until?: string }) => { calls++; if (o.until) return []; at = o.before ? at + 1 : 1; return at <= PAGES ? page : real; }) as never;
    let n = 0;
    for (; n < 6 && !fresh.log.feedLogComplete(ids()); n++) { calls = 0; await list(fresh); expect(calls).toBeLessThanOrEqual(100); t += 11_000; }
    expect(n).toBeLessThanOrEqual(3);
    expect((await list(fresh)).sort()).toEqual([...m].sort());
  });
  it("the limits hold on a server whose reads of the log are always short", async () => {
    const cfg = rules({ globalPerHour: 3 });
    for (let i = 0; i < 3; i++) expect(await status(one, w.add().mint, cfg)).toBe("created");
    const fresh = await instance();
    short(0, Infinity);
    const refused: string[] = [];
    for (let i = 0; i < 6; i++) { refused.push(await status(fresh, w.add().mint, cfg)); t += 11_000; }
    expect(refused.every((s) => s === "limited" || s === "unavailable")).toBe(true);
    expect(c.sent).toHaveLength(3);
  });
  it("wakes the log does not show are counted", async () => {
    const m = await asleep(3), cfg = rules({ globalPerHour: 2 });
    for (const x of m.slice(0, 2)) expect(await status(await instance(), x, cfg)).toBe("woken");
    c.sigs = c.sigs.filter((s) => !s.memo?.includes('"wake"'));
    expect(await status(await instance(), m[2]!, cfg)).toBe("limited");
  });
  it("one read of the accounts that lacks a feed does not lose it", async () => {
    const m = await three(), fresh = await instance(), scan = c.conn.getProgramAccounts;
    t += HOUR;
    c.conn.getProgramAccounts = (async (...a: Parameters<typeof scan>) => ((await scan(...a)) as unknown[]).slice(1)) as never;
    await list(fresh);
    c.conn.getProgramAccounts = scan;
    for (let i = 0; i < 7; i++) { t += 11_000; await list(fresh); }
    expect((await list(fresh)).sort()).toEqual([...m].sort());
  });
  it.each([0, 2])("a new server whose first read of all accounts shows %i of 3 feeds asks for the others by address: its first list is whole", async (keep) => {
    const m = await three(), fresh = await instance(), scan = c.conn.getProgramAccounts;
    t += HOUR;
    c.conn.getProgramAccounts = (async (...a: Parameters<typeof scan>) => ((await scan(...a)) as unknown[]).slice(0, keep)) as never;
    expect((await list(fresh)).sort()).toEqual([...m].sort());
    expect(fresh.log.feedLogComplete(ids())).toBe(true); expect(fresh.log.unreadFeeds(ids())).toEqual([]);
  });
  it("a log full of memos that name feeds that do not exist costs a bounded number of reads, and the oldest and the newest real feed are still found", async () => {
    const m = await three(), junk = c.sigs[0]!, own = c.sigs.slice(), name = (i: number) => ({ ...junk, signature: `n${i}`, memo: junk.memo!.replace(feedOf(m[0]!), Keypair.generate().publicKey.toBase58()) });
    c.sigs = [own[0]!, ...Array.from({ length: 900 }, (_, i) => name(i)), ...own.slice(1)]; t += HOUR;
    c.conn.getProgramAccounts = (async () => []) as never;
    const fresh = await instance(), many = vi.spyOn(c.conn, "getMultipleAccountsInfo");
    expect((await list(fresh)).sort()).toEqual([...m].sort());
    expect(many.mock.calls.length).toBeLessThanOrEqual((2 * fresh.log.ASK_MAX) / 100);
  });
  it("the log is read again for a feed no memo explains after 1, 2, 4 and 8 minutes and then every 10; a memo that shows up later is found then", async () => {
    const m = await three(), hidden = c.sigs.pop()!; vi.spyOn(console, "error").mockImplementation(() => {});
    const fresh = await instance(), read = vi.spyOn(c.conn, "getSignaturesForAddress"), from = t, full: number[] = [];
    await list(fresh); read.mockClear();
    for (let i = 0; i < 6 * 45; i++) { t += 10_000; await list(fresh); if (read.mock.calls.some(([, o]) => !o?.until)) full.push(Math.round((t - from) / 60_000)); read.mockClear(); }
    expect(full.slice(0, 7)).toEqual([1, 3, 7, 15, 25, 35, 45]);
    c.sigs.push(hidden);
    for (let i = 0; i < 6 * 11; i++) { t += 10_000; await list(fresh); }
    expect((await list(fresh)).sort()).toEqual([...m].sort()); expect(fresh.log.unreadFeeds(ids())).toEqual([]);
  });
  it("a feed no memo ever explains does not hold the list of a new server back, and the log is not read again and again for it", async () => {
    const m = await three(), odd = Keypair.generate().publicKey.toBase58(), copy = Buffer.from(c.accounts.get(feedOf(m[0]!))!.data);
    copy.fill(9, 72, 104); c.accounts.set(odd, { owner: c.program, data: copy, lamports: 1 });
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fresh = await instance(), read = vi.spyOn(c.conn, "getSignaturesForAddress");
    expect((await list(fresh)).sort()).toEqual([...m].sort()); // in the first answer
    expect(fresh.log.feedLogComplete(ids())).toBe(true);
    expect(fresh.log.unreadFeeds(ids())).toEqual([odd]);
    expect(read).toHaveBeenCalledTimes(1 + fresh.log.REREADS);
    const whole = async (minutes: number) => { read.mockClear(); for (let i = 0; i < minutes * 6; i++) { t += 10_000; await list(fresh); } return read.mock.calls.filter(([, o]) => !o?.until).length; };
    expect(await whole(10)).toBeLessThanOrEqual(4);
    expect(await whole(60)).toBeLessThanOrEqual(6);
  });
});

describe("what holds a place", () => {
  it("pushers that stop for a while do not free the places of the feeds they push", async () => {
    const cfg = rules({ maxFeeds: 4 }), m: string[] = [];
    for (let i = 0; i < 4; i++) { const { mint } = w.add(); m.push(mint); expect(await status(one, mint, cfg)).toBe("created"); }
    t += 2 * HOUR; for (const x of m) pushed(x);
    c.slot += 151;
    expect(await status(one, w.add().mint, cfg)).toBe("full");
    expect(await status(await instance(), w.add().mint, cfg)).toBe("full");
    c.slot += 9_000; // an hour without any pusher: whoever comes back first gets a place
    expect(await status(one, w.add().mint, cfg)).toBe("created");
  });
  it("with no pusher running, new feeds hold their places for the hour the pushers would keep them", async () => {
    const cfg = rules({ maxFeeds: 3 });
    for (let i = 0; i < 3; i++) { expect(await status(one, w.add().mint, cfg)).toBe("created"); t += 10 * 60_000; }
    expect(await status(await instance(), w.add().mint, cfg)).toBe("full");
    t += 30 * 60_000; // the first one is an hour old now
    expect(await status(one, w.add().mint, cfg)).toBe("created");
  });
  it("a feed that stopped while the others go on frees its place", async () => {
    const cfg = rules({ maxFeeds: 2 }), a = w.add().mint, b = w.add().mint;
    await ask(one, a, cfg); await ask(one, b, cfg);
    t += 2 * HOUR; pushed(a, c.slot - 151); pushed(b);
    expect(await status(one, w.add().mint, cfg)).toBe("created");
  });
  it("a stalled feed can be started again when every place is taken: it has one", async () => {
    const cfg = rules({ maxFeeds: 2 }), a = w.add().mint, b = w.add().mint;
    await ask(one, a, cfg); await ask(one, b, cfg);
    t += 2 * HOUR; pushed(a); pushed(b); c.slot += 151;
    expect(await status(one, a, cfg)).toBe("woken");
  });
  it("new feeds of another server hold their places while a node that is behind does not show them", async () => {
    const cfg = rules({ maxFeeds: 3 }), two = await instance();
    for (let i = 0; i < 3; i++) expect(await status(one, w.add().mint, cfg)).toBe("created");
    expect(await list(two)).toHaveLength(3);
    c.conn.getProgramAccounts = (async () => []) as never;
    expect(await status(two, w.add().mint, cfg)).toBe("full");
    expect(c.sent).toHaveLength(3);
  });
  it("three missing answers within a second do not free the places of new feeds", async () => {
    const cfg = rules({ maxFeeds: 4 }), scan = c.conn.getProgramAccounts, many = c.conn.getMultipleAccountsInfo, feeds = new Set<string>();
    for (let i = 0; i < 4; i++) { const { mint } = w.add(); feeds.add(feedOf(mint)); expect(await status(one, mint, cfg)).toBe("created"); }
    c.conn.getProgramAccounts = (async () => []) as never; // a node that is behind
    c.conn.getMultipleAccountsInfo = (async (ks: { toBase58(): string }[]) => (await many.call(c.conn, ks as never)).map((a, i) => (feeds.has(ks[i]!.toBase58()) ? null : a))) as never;
    for (let i = 0; i < 5; i++) { t += 300; expect(await status(one, w.add().mint, cfg)).toBe("full"); }
    c.conn.getProgramAccounts = scan; c.conn.getMultipleAccountsInfo = many;
    expect(c.sent).toHaveLength(4);
  });
});

describe("tickets", () => {
  it("races lost to another server do not pause starting", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cfg = rules({});
    const taken = async (...a: Parameters<Chain["send"]>) => { // somebody else is always a moment faster
      for (const ix of a[1].instructions) if (ix.data.readUInt32LE(0) === 9 && ix.keys[0]) c.accounts.set(ix.keys[0].pubkey.toBase58(), { owner: c.program, data: Buffer.alloc(1), lamports: 1 });
      return c.send(...a);
    };
    for (let i = 0; i < 2; i++) expect(await status(one, w.add().mint, cfg, { send: taken })).toBe("unavailable");
    expect(await status(one, w.add().mint, cfg)).toBe("created");
  });
  it("lamports a stranger sends to every ticket of the hour neither use nor block one", async () => {
    const cfg = rules({ globalPerHour: 3 });
    for (let n = 0; n < 3; n++) c.accounts.set(pushfeed.deriveTicket(c.admin.publicKey, c.set, Math.floor(NOW / HOUR), n).toBase58(), { owner: Keypair.generate().publicKey, data: Buffer.alloc(0), lamports: 5 });
    for (let i = 0; i < 3; i++) expect(await status(one, w.add().mint, cfg)).toBe("created");
    expect(await ask(one, w.add().mint, cfg)).toMatchObject({ status: "limited", retryAfterSec: 3300 });
  });
  it("a node that is behind does not show the tickets this server used: no one is sent twice", async () => {
    const cfg = rules({ globalPerHour: 6 }), many = c.conn.getMultipleAccountsInfo, tried: string[] = [];
    c.conn.getMultipleAccountsInfo = (async (ks: never[]) => (await many.call(c.conn, ks)).map((a) => (a?.data.length === 1 ? null : a))) as never;
    const send: Chain["send"] = (...a) => { tried.push(a[1].instructions.find((ix) => ix.data.readUInt32LE(0) === 9)!.keys[0]!.pubkey.toBase58()); return c.send(...a); };
    for (let i = 0; i < 6; i++) expect(await status(one, w.add().mint, cfg, { send })).toBe("created");
    expect(new Set(tried).size).toBe(6);
    expect(tried).toHaveLength(6);
  });
  it("a node that shows the tickets but not yet the wakes: this server counts its own", async () => {
    const [a, b, d] = await asleep(3), cfg = rules({ maxFeeds: 2 }), many = c.conn.getMultipleAccountsInfo;
    t += HOUR;
    const tickets = new Set(Array.from({ length: cfg.globalPerHour }, (_, n) => pushfeed.deriveTicket(c.admin.publicKey, c.set, Math.floor(t / HOUR), n).toBase58()));
    c.conn.getMultipleAccountsInfo = (async (ks: { toBase58(): string }[]) => (await many.call(c.conn, ks as never)).map((x, i) => (x?.data.length === 1 && !tickets.has(ks[i]!.toBase58()) ? null : x))) as never;
    expect(await status(one, a!, cfg)).toBe("woken");
    expect(await status(one, b!, cfg)).toBe("woken");
    expect(await status(one, d!, cfg)).toBe("full");
  });
  it("a start with an unknown end can be tried again in the next hour, also when it has the last place", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cfg = rules({ maxFeeds: 1 }), { mint } = w.add();
    t += 54 * 60_000; c.fail = new Error("timeout"); // 12:59
    expect(await status(one, mint, cfg)).toBe("unavailable");
    c.fail = null; t += 2 * 60_000;
    expect(await status(one, w.add().mint, cfg)).toBe("full"); // it may still land: nobody else gets the place
    expect(await status(one, mint, cfg)).toBe("created");
  });
  it("a rejected start gives its ticket back; one with an unknown end keeps it", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cfg = rules({ globalPerHour: 1 });
    c.fail = Object.assign(new Error("x"), { name: "ServerSignatureExecutionError" });
    expect(await status(one, w.add().mint, cfg)).toBe("unavailable");
    c.fail = new Error("timeout");
    expect(await status(one, w.add().mint, cfg)).toBe("unavailable");
    c.fail = null;
    expect(await status(one, w.add().mint, cfg)).toBe("limited");
  });
  it("addresses are the ones web3.js derives, and differ by admin, set, hour and number", async () => {
    const { PublicKey, SystemProgram } = await import("@solana/web3.js"), a = Keypair.generate().publicKey, s = Keypair.generate().publicKey;
    expect(pushfeed.deriveTicket(a, s, 5, 7).toBase58()).toBe((await PublicKey.createWithSeed(a, `${s.toBase58().slice(0, 8)}:5:7`, SystemProgram.programId)).toBase58());
    const all = [[a, s, 5, 7], [a, s, 5, 8], [a, s, 6, 7], [a, a, 5, 7], [s, s, 5, 7]] as const;
    expect(new Set(all.map((x) => pushfeed.deriveTicket(...x).toBase58())).size).toBe(5);
  });
});
