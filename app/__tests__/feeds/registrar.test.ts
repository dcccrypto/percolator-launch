// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, SendTransactionError, SystemProgram, type Connection } from "@solana/web3.js";
import { resetCollectCache, UpstreamError } from "@/lib/feeds/collect";
import { readFeedLog, resetFeedLog } from "@/lib/feeds/feed-log";
import { deriveFeedKey, emptiable, readAdmin, CHECKING, KEPT_STAYS, OWNERS_UNREAD, OWNERS_WAIT_MS, registerFeed as ask, resetRegistrar, WARM_EVERY_MS, WARM_PER_IP, warmFeed, type Deps } from "@/lib/feeds/registrar";
import { createFeedTx, deriveFeedLog, policyHash, wakeFeedTx } from "@/lib/feeds/pushfeed";
import { RULES, seenBy, type PoolFact, type RuleConfig, type Stays } from "@/lib/feeds/rules";
import { namedPools } from "@/lib/feeds/by-name";
import { feedEventsInMemo, FLAGS, memoText, type FeedEvent } from "@/lib/feeds/user-policy";
import { resetRentCache } from "@/lib/engine/rent";
import { Chain, FEED_RENT, HOUR, NOW, World, key } from "./world";

let w: World, c: Chain, t = NOW;
beforeEach(() => { resetCollectCache(); resetFeedLog(); resetRegistrar(); w = new World(); c = new Chain(); t = NOW; c.now = () => t; });
const deps = (o: Partial<Deps> = {}): Deps => ({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => t, ...o });
/** a caller who pays: the rent is at the address before the server is asked */
const registerFeed: typeof ask = (d, mint, ip, quote) => { c.fund(mint); return ask(d, mint, ip, quote); };
const logKey = () => deriveFeedLog(c.program, c.set).toBase58();

describe("creating a feed", () => {
  it("creates once, signed by the admin and the derived feed key, and lists it from the log", async () => {
    const { mint, pools } = w.add({ symbol: "$Bonk", price: 2e-6, decimals: 5, pools: [{ liq: 90_000 }, { dex: "m2", quote: "USDC", liq: 50_000 }] });
    const r = await registerFeed(deps(), mint, "1.1.1.1");
    const feed = deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58();
    expect(r).toMatchObject({ status: "created", feed, mint, symbol: "Bonk", displaySymbol: "1MBonk", unitExp: -12, tier: "standard", flags: [], oiCapUsd: 200, testOnly: true, spreadBps: 100, priceUsd: 2e-6, signature: "sig0" });
    expect(c.sent[0]!.signers.map((s) => s.publicKey.toBase58())).toEqual([c.admin.publicKey.toBase58(), feed]);
    const [event] = feedEventsInMemo(c.sigs[0]!.memo) as FeedEvent[];
    expect(event!.p).toEqual([["wp", pools[0], "SOL"], ["m2", pools[1], "USDC"]]);
    expect(c.accounts.get(feed)!.data.subarray(72, 104)).toEqual(policyHash(event!));
    resetFeedLog(); // another instance reads it from chain
    expect((await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event.f)).toEqual([feed]);
    expect(await registerFeed(deps(), mint, "1.1.1.1")).toMatchObject({ status: "ready", feed, oiCapUsd: 200 });
    expect(c.sent).toHaveLength(1);
  });
  it.each([["nothing", 0], ["a huge figure", 1e12]])("the node answers the rent question with %s: a start pays its ticket the app's own rate", async (_, said) => {
    resetRentCache(); // a figure that an earlier row was told is kept
    const { mint } = w.add({ pools: [{ liq: 150_000 }] }), conn = { ...c.conn, getMinimumBalanceForRentExemption: async () => said } as unknown as Connection;
    expect(await registerFeed(deps({ conn }), mint, "1.1.1.1")).toMatchObject({ status: "created" });
    expect(c.sent[0]!.tx.instructions.filter((i) => i.programId.equals(SystemProgram.programId) && i.data.readUInt32LE(0) === 2).map((i) => Number(i.data.readBigUInt64LE(4)))).toEqual([129 * 5_080]);
  });
  it("a balance below nothing for the address of a feed is refused: nobody is asked to pay for it", async () => {
    const { mint } = w.add({ pools: [{ liq: 150_000 }] });
    c.fund(mint, -5_000_000_000);
    await expect(ask(deps(), mint, "1.1.1.1")).rejects.toThrow(/ask another node/);
    expect(c.sent).toHaveLength(0);
  });
  it("offers 2 % instead of 1 % for a wild day, a young token or unknown price history, and asks for the history only when the age does not settle it", async () => {
    const quoted = async (bars: number[][] | "down" | undefined, ageH = 1000) => {
      const { mint, pools } = w.add({ pools: [{ liq: 150_000, ageH }] });
      if (bars) w.bars.set(pools[0]!, bars);
      w.requests.length = 0;
      const r = await ask(deps(), mint, "a", true);
      return { spread: (r as { spreadBps: number }).spreadBps, asked: w.requests.filter((q) => q.url.includes("/ohlcv/")).map((q) => q.url) };
    };
    const at = NOW / 1000, bar = (ago: number, high: number, low: number) => [at - ago * 3600, low, high, low, high, 1];
    const calm = await quoted([bar(1, 1.6, 1.2), bar(20, 1.3, 1)]);
    expect(calm.spread).toBe(100);
    expect(calm.asked).toEqual([expect.stringContaining("/ohlcv/hour?aggregate=1&limit=25&currency=usd&token=")]);
    expect((await quoted([bar(1, 1.61, 1.2), bar(20, 1.3, 1)])).spread).toBe(200);
    expect((await quoted([bar(1, 1.1, 1), bar(30, 9, 1)])).spread).toBe(100); // the day before does not count
    expect((await quoted("down")).spread).toBe(200);
    expect((await quoted([])).spread).toBe(200);
    expect(await quoted(undefined, 48)).toEqual({ spread: 200, asked: [] });
  });
  it("concurrent requests for one mint make one feed", async () => {
    const { mint } = w.add();
    const res = await Promise.all([1, 2, 3].map(() => registerFeed(deps(), mint, "1.1.1.1")));
    expect(res.map((r) => r.status)).toEqual(["created", "ready", "ready"]);
    expect(c.sent).toHaveLength(1);
  });
  it("another instance winning the race reports ready", async () => {
    const { mint } = w.add();
    const send: Deps["send"] = async (conn, tx, s) => { await c.send(conn, tx, s); throw new Error("account already in use"); };
    expect((await registerFeed(deps({ send }), mint, "a")).status).toBe("ready");
  });
  it("without the rent it only quotes: nothing is sent, nobody is charged, and a part of the rent is counted", async () => {
    const { mint } = w.add(), feed = deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58();
    for (let i = 0; i < 20; i++) expect(await ask(deps(), mint, "a")).toMatchObject({ status: "unfunded", feed, lamports: FEED_RENT, oiCapUsd: 200, testOnly: true, spreadBps: 100, unitExp: -9, priceUsd: 0.01 });
    c.fund(mint, 1); // a stranger's lamport does not block it
    expect(await ask(deps(), mint, "a")).toMatchObject({ status: "unfunded", lamports: FEED_RENT - 1 });
    expect(c.sent).toHaveLength(0);
    c.accounts.get(feed)!.lamports = FEED_RENT + 5;
    expect(await ask(deps(), mint, "a", true)).toMatchObject({ status: "unfunded", lamports: 0 }); // a quote never starts it
    expect((await ask(deps(), mint, "a")).status).toBe("created");
    expect(c.spent).toBe((1 + 128) * 6_960); // the ticket
  });
  it("the feed carries the cap, and a later quote never offers more than it", async () => {
    const { mint } = w.add({ pools: [{ liq: 5_000_000 }] });
    await registerFeed(deps(), mint, "a");
    expect(c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data.readBigUInt64LE(528)).toBe(5_500_000_000n);
    for (const p of w.pairs.get(mint)! as { liquidity: { usd: number; base: number; quote: number } }[]) p.liquidity = { usd: 9_000_000, base: 450_000_000, quote: 45_000 };
    resetCollectCache();
    expect(await registerFeed(deps(), mint, "a", true)).toMatchObject({ status: "ready", oiCapUsd: 5_500, spreadBps: 100 });
  });
  it("a refused token stays refused when its rent was paid, and the rent waits for the next try", async () => {
    const { mint } = w.add({ pools: [{ liq: 100 }] });
    expect((await registerFeed(deps(), mint, "a")).status).toBe("refused");
    expect(c.sent).toHaveLength(0);
    expect(c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.lamports).toBe(FEED_RENT);
  });
  it("feed keys depend on the admin key, the set and the mint", () => {
    const a = Keypair.generate(), s = Keypair.generate().publicKey, m = key();
    const k = (x = a, y = s, z = m) => deriveFeedKey(x, y, z).publicKey.toBase58();
    expect(k()).toBe(k());
    expect(new Set([k(), k(Keypair.generate()), k(a, Keypair.generate().publicKey), k(a, s, key())]).size).toBe(4);
  });
});

describe("the real transaction", () => {
  it("fits in a packet with 3 pools, every flag and a 12 character symbol", () => {
    const admin = Keypair.generate(), feed = Keypair.generate(), program = Keypair.generate().publicKey, set = Keypair.generate().publicKey;
    const event: FeedEvent = { pf: 1, op: "feed", f: feed.publicKey.toBase58(), m: key(), s: "WWWWWWWWWWWW", d: 12, u: -12, p: [["r4", key(), "USDC"], ["m2", key(), "USDT"], ["wp", key(), "SOL"]], t: "standard", g: [...FLAGS] };
    const ticket = { hour: 999_999, n: 59, rentLamports: 897_840 };
    const tx = createFeedTx({ ticket, program, set, admin: admin.publicKey, feed, event, capUsd: 100_000_000_000n });
    tx.recentBlockhash = key();
    tx.sign(admin, feed);
    const size = tx.serialize().length;
    expect(size).toBeLessThanOrEqual(1232);
    expect(tx.instructions.at(-1)!.data.toString()).toBe(memoText(event));
    const init = tx.instructions.at(-2)!;
    expect([...init.data.subarray(0, 2)]).toEqual([2, 256 - 12]);
    expect(init.data.readBigUInt64LE(40)).toBe(100_000_000_000n);
    expect(init.keys[4]).toMatchObject({ pubkey: deriveFeedLog(program, set), isSigner: false, isWritable: false });
  });
  it("the wake names the log read-only and the admin signs it", () => {
    const admin = Keypair.generate(), program = Keypair.generate().publicKey, set = Keypair.generate().publicKey, feed = Keypair.generate().publicKey;
    const tx = wakeFeedTx(program, set, admin.publicKey, feed, { hour: 999_999, n: 59, rentLamports: 897_840 }, 9_999_999);
    tx.recentBlockhash = key();
    tx.sign(admin);
    tx.serialize();
    expect(tx.instructions[0]!.keys[2]).toMatchObject({ pubkey: deriveFeedLog(program, set), isWritable: false });
    expect(feedEventsInMemo(`[1] ${tx.instructions[1]!.data.toString()}`)).toEqual([{ pf: 1, op: "wake", f: feed.toBase58() }]);
  });
});

describe("waking", () => {
  it("wakes a feed nobody pushes, at most once per 5 minutes", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const status = async () => (await registerFeed(deps(), mint, "a")).status;
    expect(await status()).toBe("ready"); // just created: awake
    t += 5 * 60_000;
    expect(await status()).toBe("woken");
    expect(await status()).toBe("ready");
    t += 5 * 60_000;
    const data = c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data;
    data.writeBigUInt64LE(BigInt(c.slot - 150), 24); // pushed 150 slots ago: still being pushed
    expect(await status()).toBe("ready");
    data.writeBigUInt64LE(BigInt(c.slot - 151), 24);
    expect(await status()).toBe("ready"); // the same visitor woke it this hour: nothing more is to be done for it
    expect((await registerFeed(deps(), mint, "b")).status).toBe("woken");
    expect(c.sent).toHaveLength(3);
  });
});

describe("an existing feed is checked again", () => {
  const setLiquidity = (mint: string, usd: number) => { for (const p of w.pairs.get(mint)! as { liquidity: { usd: number } }[]) p.liquidity.usd = usd; resetCollectCache(); };
  it("near the floor it stays usable; a collapsed token is refused; a failed lookup answers a quote on the feed, and a launch waits", async () => {
    const { mint } = w.add({ pools: [{ liq: 30_000 }] });
    expect((await registerFeed(deps(), mint, "a")).status).toBe("created");
    setLiquidity(mint, 13_000);
    expect(await registerFeed(deps(), mint, "a")).toMatchObject({ status: "ready", oiCapUsd: 200, testOnly: true });
    setLiquidity(mint, 12_000);
    expect(await registerFeed(deps(), mint, "a")).toMatchObject({ status: "refused", reasons: [expect.stringContaining("$12,000")] });
    resetCollectCache();
    const down = (async () => new Response("busy", { status: 500 })) as typeof fetch;
    expect(await registerFeed(deps({ fetch: down }), mint, "a", true)).toMatchObject({ status: "ready", oiCapUsd: 200, testOnly: true });
    expect(await registerFeed(deps({ fetch: down }), mint, "a")).toMatchObject({ status: "unavailable", error: expect.stringContaining("cannot be checked right now") });
  });
  it("its cap is counted over its own pools, by depth and volume, and never above what the feed was given", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 2_000_000 }] });
    await registerFeed(deps(), mint, "a");
    type Pair = { pairAddress: string; liquidity: { usd: number; base: number; quote: number }; volume?: { h24: number } };
    const own = (usd: number, vol: number) => { const p = (w.pairs.get(mint) as Pair[]).find((x) => x.pairAddress === pools[0])!; p.liquidity = { usd, base: usd / 2 / 0.01, quote: usd / 2 / 100 }; p.volume = { h24: vol }; resetCollectCache(); };
    w.add({ mint, pools: [{ liq: 9_000_000, dex: "m2" }] }); w.tokens.pop(); // a deeper pool that the feed does not read
    const cap = async () => (await registerFeed(deps(), mint, "a", true) as { oiCapUsd: number }).oiCapUsd;
    own(1_000_000, 0); expect(await cap()).toBe(1_100);
    own(1_000_000, 200_000); expect(await cap()).toBe(1_200);
    own(5_000_000, 0); expect(await cap()).toBe(2_200);
  });
});

describe("limits", () => {
  const cfg = { ...RULES.devnet, globalPerHour: 25, wakesPerHour: 1_000, perIpPerHour: 2, globalPerHour: 3, maxFeeds: 4 };
  const make = (ip: string) => registerFeed(deps({ cfg }), w.add().mint, ip);
  it("refusals are not charged; per IP, per hour and total", async () => {
    for (let i = 0; i < 3; i++) expect((await registerFeed(deps({ cfg }), w.add({ pools: [{ liq: 100 }] }).mint, "a")).status).toBe("refused");
    expect((await make("a")).status).toBe("created");
    expect((await make("a")).status).toBe("created");
    expect(await make("a")).toMatchObject({ status: "limited", retryAfterSec: 3600 });
    expect((await make("b")).status).toBe("created");
    expect((await make("c")).status).toBe("limited"); // global
    t += HOUR;
    for (const f of await readFeedLog(c.conn, deps().ids, 0, t)) c.accounts.get(f.event.f)!.data.writeBigUInt64LE(BigInt(c.slot), 24); // all three are being pushed
    expect((await make("a")).status).toBe("created");
    expect(await make("a")).toMatchObject({ status: "full", error: expect.stringMatching(/^No room for new tokens now/) });
  });
  it("feeds that went to sleep do not hold a slot, for a new feed or for a wake", async () => {
    const first = w.add().mint;
    expect((await registerFeed(deps({ cfg }), first, "a")).status).toBe("created");
    await make("b"); await make("c");
    t += HOUR;
    await make("d");
    expect(await make("e")).toMatchObject({ status: "created" }); // 4 in the log, 1 awake
    const awake = (await readFeedLog(c.conn, deps().ids, 0, t)).filter((f) => f.event.m !== first);
    for (const f of awake) c.accounts.get(f.event.f)!.data.writeBigUInt64LE(BigInt(c.slot), 24);
    expect(await registerFeed(deps({ cfg }), first, "a")).toMatchObject({ status: "full" }); // the other four run
    c.accounts.get(awake[0]!.event.f)!.data.writeBigUInt64LE(1n, 24);
    expect((await registerFeed(deps({ cfg }), first, "a")).status).toBe("woken");
  });
  it("concurrent creations of different mints cannot pass the limit", async () => {
    const res = await Promise.all([1, 2, 3, 4].map(() => make("a")));
    expect(res.filter((r) => r.status === "created")).toHaveLength(2);
  });
  it("the hourly and total limits survive a restart, from the log", async () => {
    await make("a"); await make("b"); await make("c");
    resetRegistrar(); resetFeedLog();
    expect((await make("d")).status).toBe("limited");
  });
  it("a rejected transaction gives the slot back; an unknown outcome does not", async () => {
    c.fail = Object.assign(new Error("x"), { name: "ServerSignatureExecutionError" });
    for (let i = 0; i < 4; i++) expect((await make("a")).status).toBe("unavailable");
    t += 10 * 60_000; // past the pause after 3 rejections in a row
    c.fail = new Error("timeout");
    await make("a"); await make("a");
    expect((await make("a")).status).toBe("limited");
  });
});

describe("the feed log is checked against the chain", () => {
  it("ignores a forged event, a failed transaction, a foreign owner and junk; retries an invisible account; drops a closed one", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const [real] = feedEventsInMemo(c.sigs[0]!.memo) as FeedEvent[];
    const forged = { ...real!, s: "SCAM" };
    c.log(logKey(), memoText(forged));
    c.log(logKey(), "hello");
    const other = { ...real!, f: key() };
    c.log(logKey(), memoText(other), { InstructionError: 0 });
    const foreign = { ...real!, f: key() };
    c.accounts.set(foreign.f, { owner: Keypair.generate().publicKey, data: c.accounts.get(real!.f)!.data });
    c.log(logKey(), memoText(foreign));
    const late = { ...real!, f: key() };
    c.log(logKey(), memoText(late));
    resetFeedLog();
    const list = async () => (await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event);
    expect(await list()).toEqual([real]);
    const data = Buffer.from(c.accounts.get(real!.f)!.data);
    policyHash(late).copy(data, 72);
    c.accounts.set(late.f, { owner: c.program, data, lamports: 1 });
    t += 120_000; // past the cursor lag: the cursor moves and the late account is still picked up
    expect((await list()).map((e) => e.f)).toEqual([real!.f, late.f]);
    c.accounts.delete(late.f);
    await list(); await list(); // two missing answers keep it
    expect(await list()).toEqual([real]);
  });
});

describe("admin key", () => {
  it("from a file or the env; a bad one is off", () => {
    const k = Keypair.generate(), json = JSON.stringify([...k.secretKey]);
    expect(readAdmin({ LEAN_FEED_ADMIN_KEYPAIR: json } as never)!.publicKey.equals(k.publicKey)).toBe(true);
    expect(readAdmin({ LEAN_FEED_ADMIN_KEYPAIR_FILE: "/x" } as never, () => json)!.publicKey.equals(k.publicKey)).toBe(true);
    expect(readAdmin({ LEAN_FEED_ADMIN_KEYPAIR: "[1,2]" } as never)).toBeNull();
    expect(readAdmin({} as never)).toBeNull();
  });
});

describe("a listed feed account must be PushFeed's, on the pinned set, in the announced unit", () => {
  const cold = async (change: (a: { owner: unknown; data: Buffer }) => void) => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const account = c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!;
    resetFeedLog();
    expect(await readFeedLog(c.conn, deps().ids, 0, t)).toHaveLength(1);
    change(account);
    resetFeedLog();
    return readFeedLog(c.conn, deps().ids, 0, t);
  };
  it("the same record owned by another program is not listed", async () => {
    expect(await cold((a) => { a.owner = Keypair.generate().publicKey; })).toEqual([]);
  });
  it("the same record on another set is not listed", async () => {
    expect(await cold((a) => { Keypair.generate().publicKey.toBuffer().copy(a.data, 40); })).toEqual([]);
  });
  it("the same record stored with another unit is not listed", async () => {
    expect(await cold((a) => { a.data.writeInt8(a.data.readInt8(38) === -6 ? -9 : -6, 38); })).toEqual([]);
  });
});

describe("a failed send", () => {
  it("is logged by error name only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    c.fail = new Error("fetch failed: https://rpc.example/?api-key=SECRET");
    const r = await registerFeed(deps(), w.add().mint, "a");
    expect(r.status).toBe("unavailable");
    expect(JSON.stringify([r, log.mock.calls])).not.toContain("SECRET");
    expect(log).toHaveBeenCalledWith("[lean-feeds] feed creation failed: Error");
    log.mockRestore();
  });
});

describe("a listed feed is checked again on every read", () => {
  it.each<[string, (a: { owner: unknown; data: Buffer }) => void]>([
    ["is owned by another program", (a) => { a.owner = Keypair.generate().publicKey; }],
    ["is on another set", (a) => { Keypair.generate().publicKey.toBuffer().copy(a.data, 40); }],
    ["stores another policy", (a) => { a.data.fill(7, 72, 104); }],
  ])("and leaves the list when its account %s", async (_n, change) => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    t += HOUR; // nothing new in the log from here on: only the known feeds are read
    expect(await readFeedLog(c.conn, deps().ids, 0, t)).toHaveLength(1);
    change(c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!);
    expect(await readFeedLog(c.conn, deps().ids, 0, t)).toEqual([]);
  });
  it("a memo that names a real feed with another policy is never listed, older or newer than the real one", async () => {
    await registerFeed(deps(), w.add().mint, "a");
    const [real] = feedEventsInMemo(c.sigs[0]!.memo) as FeedEvent[], forged = memoText({ ...real!, s: "SCAM" });
    c.log(logKey(), forged);
    c.sigs.unshift({ ...c.sigs[1]!, signature: "older" });
    resetFeedLog();
    expect((await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event)).toEqual([real]);
  });
});

describe("strangers and heavy users", () => {
  const start = async (n: number, cfg: RuleConfig) => {
    const mints: string[] = [];
    for (let i = 0; i < n; i++) { const m = w.add().mint; mints.push(m); expect((await registerFeed(deps({ cfg }), m, `ip${i}`)).status).toBe("created"); t += HOUR; }
    return mints; // an hour apart and never pushed: all asleep
  };
  it("thousands of junk memos do not hide a real feed from a new instance, and cost it one read of the feed accounts", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const [real] = feedEventsInMemo(c.sigs[0]!.memo) as FeedEvent[];
    for (let i = 0; i < 2_500; i++) c.log(logKey(), memoText({ ...real!, f: key() }));
    resetFeedLog(); t += 2 * HOUR;
    const scan = vi.spyOn(c.conn, "getProgramAccounts");
    expect((await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event)).toEqual([real]);
    expect(scan).toHaveBeenCalledTimes(1);
    await readFeedLog(c.conn, deps().ids, 0, t); // the cursor is past the junk now
    expect(scan).toHaveBeenCalledTimes(1);
  }, 30_000);
  it("a log longer than one pass is read on from where it stopped", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const creation = c.sigs[0]!, junk = Array.from({ length: 1_000 }, (_, i) => ({ ...creation, signature: `j${i}`, memo: "x" }));
    let page = 0; // 100 full pages of junk, then the creation
    c.conn.getSignaturesForAddress = (async (_a: unknown, o: { until?: string }) => (o.until ? [] : ++page <= 100 ? junk : [creation])) as never;
    resetFeedLog(); t += 2 * HOUR;
    expect(await readFeedLog(c.conn, deps().ids, 0, t)).toEqual([]);
    expect(page).toBe(100);
    expect((await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event.m)).toEqual([mint]);
  });
  it("waking feeds counts against the same limits as creating them", async () => {
    const cfg = { ...RULES.devnet, oneWakeEach: false, globalPerHour: 25, wakesPerHour: 1_000, perIpPerHour: 2 };
    const mints = await start(4, cfg);
    const as = async (m: string, ip: string) => (await registerFeed(deps({ cfg }), m, ip)).status;
    expect([await as(mints[0]!, "one"), await as(mints[1]!, "one"), await as(mints[2]!, "one"), await as(mints[2]!, "two")]).toEqual(["woken", "woken", "limited", "woken"]);
    c.fail = Object.assign(new Error("x"), { name: "ServerSignatureExecutionError" }); // rejected on chain: nothing was woken, the slot comes back
    expect(await as(mints[3]!, "two")).toBe("unavailable");
    c.fail = null;
    expect(await as(mints[3]!, "two")).toBe("woken");
  });
  it("concurrent wakes and creations together cannot pass the capacity", async () => {
    const cfg = { ...RULES.devnet, globalPerHour: 25, wakesPerHour: 1_000, maxFeeds: 2 };
    const mints = await start(3, cfg);
    const res = await Promise.all([...mints, w.add().mint].map((m) => registerFeed(deps({ cfg }), m, m)));
    expect(res.map((r) => r.status).filter((x) => x === "woken" || x === "created")).toHaveLength(2);
    expect(res.map((r) => r.status).filter((x) => x === "full")).toHaveLength(2);
  });
});


/** feeds made an hour apart and never pushed: all asleep, and none of them inside the last hour once `t` has moved on */
const asleep = async (n: number) => {
  const mints: string[] = [];
  for (let i = 0; i < n; i++) { const m = w.add().mint; mints.push(m); await registerFeed(deps(), m, `seed${i}`); t += HOUR; }
  return mints;
};
/** another server instance, or this one after a restart: nothing left but the chain */
const restart = () => { resetRegistrar(); resetFeedLog(); resetCollectCache(); };
const feedOf = (mint: string) => deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58();
const wakeMemo = (mint: string) => memoText({ pf: 1, op: "wake", f: feedOf(mint) });
const status = async (mint: string, o: Partial<Deps> = {}, ip = mint) => (await registerFeed(deps(o), mint, ip)).status;
const three = { ...RULES.devnet, globalPerHour: 25, wakesPerHour: 1_000, perIpPerHour: 100, globalPerHour: 3 };

describe("the hourly limit counts every instance's creations and wakes, each once", () => {
  it("wakes made by other instances count", async () => {
    const m = await asleep(4);
    const out: string[] = [];
    for (const mint of m) { restart(); out.push(await status(mint, { cfg: three })); }
    expect(out).toEqual(["woken", "woken", "woken", "limited"]);
  });
  it("this instance's starts and the others' are added; one start is never counted twice", async () => {
    const m = await asleep(2);
    for (let i = 0; i < 2; i++) expect(await status(w.add().mint, { cfg: three })).toBe("created");
    restart();
    expect([await status(m[0]!, { cfg: three }), await status(m[1]!, { cfg: three })]).toEqual(["woken", "limited"]);
    t += HOUR; restart();
    const own: string[] = [];
    for (let i = 0; i < 4; i++) own.push(await status(w.add().mint, { cfg: three }));
    expect(own).toEqual(["created", "created", "created", "limited"]);
  });
  it("an unknown outcome that carries its signature is counted once when the chain shows it", async () => {
    const send: Deps["send"] = async (conn, tx, s) => { const signature = await c.send(conn, tx, s); throw Object.assign(new Error("slow"), { name: "ServerSignatureTimeoutError", signature }); };
    const m = await asleep(1);
    expect(await status(m[0]!, { cfg: three, send })).toBe("unavailable");
    expect([await status(w.add().mint, { cfg: three }), await status(w.add().mint, { cfg: three }), await status(w.add().mint, { cfg: three })]).toEqual(["created", "created", "limited"]);
  });
  it("a wake memo the admin did not sign counts for nothing, even when the admin is named in it", async () => {
    const m = await asleep(1);
    for (let i = 0; i < 4; i++) c.log(logKey(), wakeMemo(m[0]!));
    c.log(logKey(), wakeMemo(m[0]!), null, t, [key()], [c.admin.publicKey.toBase58()]);
    expect(await status(w.add().mint, { cfg: three })).toBe("created");
    expect(await status(m[0]!, { cfg: three })).toBe("woken");
  });
  it("a feed another instance just woke is not woken again, and holds its place in the capacity", async () => {
    const m = await asleep(1);
    expect(await status(m[0]!)).toBe("woken");
    restart();
    expect(await status(m[0]!)).toBe("ready");
    expect(await status(w.add().mint, { cfg: { ...RULES.devnet, globalPerHour: 25, wakesPerHour: 1_000, maxFeeds: 1 } })).toBe("full");
  });
});

describe("the capacity at the charge", () => {
  it("counts a creation that finished while this token was being checked", async () => {
    const cfg = { ...RULES.devnet, globalPerHour: 25, wakesPerHour: 1_000, maxFeeds: 1 }, a = w.add().mint, b = w.add().mint;
    let open!: () => void;
    const gate = new Promise<void>((r) => { open = r; });
    const slow: typeof fetch = async (u, i) => { if (String(u).includes(b)) await gate; return w.fetch(u, i); };
    const second = registerFeed(deps({ fetch: slow, cfg }), b, "2");
    await new Promise((r) => setTimeout(r, 5));
    expect(await status(a, { cfg })).toBe("created");
    open();
    expect((await second).status).toBe("full");
    expect(c.sent).toHaveLength(1);
  });
});

describe("a chain that rejects", () => {
  const rejection = () => Object.assign(new Error("x"), { name: "ServerSignatureExecutionError" });
  const simulation = () => new SendTransactionError({ action: "simulate", signature: "", transactionMessage: "Transaction simulation failed: Error processing Instruction 1: custom program error: 0x1", logs: [] });
  it("after 3 rejections in a row nothing is sent for 10 minutes; a success resets the count", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let sends = 0, fail = true;
    const send: Deps["send"] = async (conn, tx, s) => { sends++; if (fail) throw rejection(); return c.send(conn, tx, s); };
    const go = () => registerFeed(deps({ send }), w.add().mint, "a");
    for (let i = 0; i < 3; i++) await go();
    expect(await go()).toMatchObject({ status: "unavailable", error: expect.stringContaining("not working right now") });
    t += 10 * 60_000 - 1;
    await go();
    expect(sends).toBe(3);
    t += 1;
    await go(); await go(); // one try; rejected again, so paused again
    expect(sends).toBe(4);
    t += 10 * 60_000; fail = false;
    expect((await go()).status).toBe("created");
    fail = true;
    await go(); await go(); await go(); await go();
    expect(sends).toBe(8);
    vi.restoreAllMocks();
  });
  it("after the pause one transaction is tried at a time", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let sends = 0;
    const send: Deps["send"] = async () => { sends++; await new Promise((r) => setTimeout(r, 5)); throw rejection(); };
    for (let i = 0; i < 3; i++) await registerFeed(deps({ send }), w.add().mint, "a");
    t += 10 * 60_000;
    await Promise.all([1, 2, 3, 4].map(() => registerFeed(deps({ send }), w.add().mint, "a")));
    expect(sends).toBe(4);
    vi.restoreAllMocks();
  });
  it("a failed wake counts too", async () => {
    const m = await asleep(4);
    let sends = 0;
    const send: Deps["send"] = async () => { sends++; throw simulation(); };
    for (const mint of m) await registerFeed(deps({ send }), mint, "a");
    expect(sends).toBe(3);
  });
  it("a transaction refused in simulation gives the slot back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const cfg = { ...RULES.devnet, globalPerHour: 25, wakesPerHour: 1_000, perIpPerHour: 2 };
    const send: Deps["send"] = async () => { throw simulation(); };
    await status(w.add().mint, { cfg, send }, "a"); await status(w.add().mint, { cfg, send }, "a");
    expect(await status(w.add().mint, { cfg }, "a")).toBe("created");
    vi.restoreAllMocks();
  });
});

describe("a log that is not read to its end yet", () => {
  it("creates nothing and says it is still loading, then goes on once it is read", async () => {
    await registerFeed(deps(), w.add().mint, "a");
    const creation = c.sigs[0]!, junk = Array.from({ length: 1_000 }, (_, i) => ({ ...creation, signature: `j${i}`, memo: "x" }));
    const read = c.conn.getSignaturesForAddress;
    let page = 0;
    c.conn.getSignaturesForAddress = (async (_a: unknown, o: { until?: string }) => (o.until ? [] : ++page <= 100 ? junk : [creation])) as never;
    restart(); t += 2 * HOUR;
    const mint = w.add().mint;
    expect(await registerFeed(deps(), mint, "a")).toMatchObject({ status: "unavailable", error: expect.stringContaining("still loading") });
    expect(c.sent).toHaveLength(1);
    t += 11_000;
    expect(await status(mint)).toBe("created");
    c.conn.getSignaturesForAddress = read;
  });
  it("wakes nothing either", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const junk = Array.from({ length: 1_000 }, (_, i) => ({ ...c.sigs[0]!, signature: `j${i}`, memo: "x" }));
    c.conn.getSignaturesForAddress = (async () => junk) as never; // never ends, and the feed's own memo is not among what was read
    restart(); t += 2 * HOUR;
    expect(await registerFeed(deps(), mint, "a")).toMatchObject({ status: "unavailable", error: expect.stringContaining("still loading") });
    expect(c.sent).toHaveLength(1);
  }, 40_000);
  it("a log that never ends holds nothing up once every feed has its memo", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const creation = c.sigs[0]!, junk = Array.from({ length: 999 }, (_, i) => ({ ...creation, signature: `j${i}`, memo: "x" }));
    c.conn.getSignaturesForAddress = (async () => [creation, ...junk]) as never;
    restart(); t += 2 * HOUR;
    expect((await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event.m)).toEqual([mint]);
  });
  it("a pass that fails keeps what it read", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    for (let i = 0; i < 5_000; i++) c.log(logKey(), "junk");
    resetFeedLog(); t += 2 * HOUR;
    const read = c.conn.getSignaturesForAddress.bind(c.conn);
    let calls = 0;
    const conn = Object.assign(Object.create(c.conn), { getSignaturesForAddress: async (...a: Parameters<typeof read>) => { if (++calls > 2) throw new Error("429"); return read(...a); } });
    let listed: string[] = [];
    for (let i = 0; i < 8 && !listed.length; i++) { calls = 0; listed = await readFeedLog(conn, deps().ids, 0, t).then((l) => l.map((f) => f.event.m), () => []); }
    expect(listed).toEqual([mint]);
  }, 30_000);
  it("a feed memo read before a failed account read is not lost", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    resetFeedLog(); t += 2 * HOUR;
    const scan = vi.spyOn(c.conn, "getProgramAccounts").mockRejectedValueOnce(new Error("429"));
    await expect(readFeedLog(c.conn, deps().ids, 0, t)).rejects.toThrow("429");
    expect((await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event.m)).toEqual([mint]);
    scan.mockRestore();
  });
});

describe("a known feed whose account is not answered", () => {
  it.each([false, true])("stays for 2 reads, leaves at the 3rd, and comes back (with a new memo in the log: %s)", async (withNews) => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    const feed = feedOf(mint), account = c.accounts.get(feed)!;
    t += 10 * 60_000;
    const list = async () => {
      if (withNews) c.log(logKey(), memoText({ ...(feedEventsInMemo(c.sigs[0]!.memo)[0] as FeedEvent), f: key() })); // makes the read scan all feed accounts
      return (await readFeedLog(c.conn, deps().ids, 0, t)).map((f) => f.event.f);
    };
    expect(await list()).toEqual([feed]);
    c.accounts.delete(feed);
    expect([await list(), await list()]).toEqual([[feed], [feed]]);
    expect(await list()).toEqual([]);
    c.accounts.set(feed, account);
    expect(await list()).toEqual([feed]);
    c.accounts.delete(feed);
    expect([await list(), await list()]).toEqual([[feed], [feed]]); // the count starts again
  });
});

describe("waking needs the same facts as creating", () => {
  it("with the outside services down a sleeping feed is not woken", async () => {
    const m = await asleep(1);
    resetCollectCache();
    const down = (async () => new Response("", { status: 500 })) as typeof fetch;
    expect(await registerFeed(deps({ fetch: down }), m[0]!, "a")).toMatchObject({ status: "unavailable", error: expect.stringContaining("cannot be checked right now") });
    expect(c.sent).toHaveLength(1);
  });
});

describe("guards", () => {
  it("a failed transaction's memo does not make a feed older", async () => {
    const { mint } = w.add();
    await registerFeed(deps(), mint, "a");
    c.log(logKey(), c.sigs[0]!.memo!.replace(/^\[\d+\] /, ""), { InstructionError: 0 }, t - 5 * HOUR);
    c.sigs.unshift(c.sigs.pop()!); // older than the creation
    resetFeedLog();
    expect((await readFeedLog(c.conn, deps().ids, 0, t))[0]!.createdAt).toBe(NOW / 1000);
  });
  it("an admin key of another length never reaches the key library", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const load = vi.spyOn(Keypair, "fromSecretKey");
    expect(readAdmin({ LEAN_FEED_ADMIN_KEYPAIR: JSON.stringify(Array(65).fill(1)) } as never)).toBeNull();
    expect(load).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("warming the price servers", () => {
  const quoteOf = async (mint: string): Promise<FeedEvent> => {
    let seen: FeedEvent | undefined;
    await ask(deps({ warm: (e) => { seen = e; } }), mint, "1.1.1.1", true);
    return seen!;
  };
  it("only a quote for a token with no feed hands out what the feed would be made of", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 90_000 }, { dex: "m2", quote: "USDC", liq: 50_000 }] });
    expect((await quoteOf(mint)).p.map((p) => p[1])).toEqual(pools);
    const warm = vi.fn();
    expect((await registerFeed(deps({ warm }), mint, "1.1.1.1")).status).toBe("created");
    await ask(deps({ warm }), mint, "1.1.1.1", true); // the feed exists now
    expect(warm).not.toHaveBeenCalled();
  });
  it("sends one admin-signed note naming the log, which the log's reader skips", async () => {
    const { mint } = w.add();
    const event = await quoteOf(mint);
    expect(await warmFeed(deps(), event, "1.1.1.1")).toBe(true);
    expect(c.sent[0]!.signers.map((s) => s.publicKey.toBase58())).toEqual([c.admin.publicKey.toBase58()]);
    expect(c.sigs[0]!.address).toBe(logKey());
    expect(JSON.parse(c.sigs[0]!.memo!.replace(/^\[\d+\] /, ""))).toEqual({ ...event, op: "warm" });
    expect(feedEventsInMemo(c.sigs[0]!.memo)).toEqual([]);
    expect(await readFeedLog(c.conn, deps().ids, 0, t)).toEqual([]);
  });
  it("is not sent twice for a token while it is warm, nor past a visitor's share, nor from a low admin key", async () => {
    const event = await quoteOf(w.add().mint);
    expect(await warmFeed(deps(), event, "a")).toBe(true);
    expect(await warmFeed(deps(), event, "b")).toBe(false);
    t += WARM_EVERY_MS;
    expect(await warmFeed(deps(), event, "b")).toBe(true);
    for (let i = 1; i < WARM_PER_IP; i++) expect(await warmFeed(deps(), await quoteOf(w.add().mint), "a")).toBe(true);
    const next = await quoteOf(w.add().mint);
    expect(await warmFeed(deps(), next, "a")).toBe(false);
    c.balance = 2 * RULES.devnet.minAdminLamports - 1; // still enough to wake a feed
    expect(await warmFeed(deps(), next, "c")).toBe(false);
  });
});

describe("who owns the pools (owners.ts)", () => {
  /** the owners as a check would find them; a pool that is not named here cannot be read */
  const owners = (of: Record<string, Stays | "slow" | Error>, asked: string[] = []): Deps["owners"] => {
    return { check: (p) => { asked.push(p); const s = of[p]; if (s === "slow") return new Promise(() => {}); if (!s || s instanceof Error) return Promise.reject(s ?? new UpstreamError("no")); return Promise.resolve(w.look(p, s)); } };
  };
  const good: Stays = { one: 0.73, three: 0.5 }, bad: Stays = { one: 0.07, three: 0.02 };
  it("a quote and a launch on a pool that one owner can empty: refused, with the reason, and nothing is sent", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 900_000 }] });
    for (const quote of [true, false]) expect(await ask(deps({ owners: owners({ [pools[0]!]: bad }) }), mint, "a", quote)).toEqual({ status: "refused", reasons: [expect.stringMatching(/^One owner has most of the pool.* 7% of it stays/)] });
    expect(c.sent).toHaveLength(0);
  });
  it("asks only about the pools that a market would read; when one is out, about the next", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 900_000 }, { liq: 300_000, dex: "m2" }, { liq: 30_000 }] }), asked: string[] = [];
    expect(await registerFeed(deps({ owners: owners({ [pools[0]!]: good }, asked) }), mint, "a", true)).toMatchObject({ status: "unfunded" }); expect(asked).toEqual([pools[0]]);
    const next: string[] = []; await registerFeed(deps({ owners: owners({ [pools[0]!]: bad, [pools[1]!]: good }, next) }), mint, "a"); expect(next).toEqual([pools[0], pools[1]]);
    expect((feedEventsInMemo(c.sigs[0]!.memo) as FeedEvent[])[0]!.p).toEqual([["m2", pools[1], "SOL"]]);
  });
  it("the floor rests only on pools whose owners are known: one that can be emptied does not fill it up", async () => {
    const all: Stays = { one: 0.95, three: 0.9 }, spec = { pools: [{ liq: 12_000 }, { liq: 11_900, dex: "m2" as const }, { liq: 11_800, dex: "rc" as const }] }, x = w.add(spec), asked: string[] = [];
    expect(await ask(deps({ owners: owners({ [x.pools[0]!]: all, [x.pools[1]!]: all, [x.pools[2]!]: bad }, asked) }), x.mint, "a", true)).toMatchObject({ status: "refused" }); expect(asked).toEqual(x.pools);
    const y = w.add(spec); expect(await registerFeed(deps({ owners: owners({ [y.pools[0]!]: all, [y.pools[1]!]: all, [y.pools[2]!]: all }) }), y.mint, "a", true)).toMatchObject({ status: "unfunded" });
  });
  it("what the look finds in the pool counts, not what a token service says: less on either side, and the floor is of that; a pool without SOL or dollars is none that was looked at", async () => {
    const spec = { pools: [{ liq: 900_000 }] }, seen = (holds: { quoteSide: number; tokenSide: number } | null) => ({ owners: { check: async () => ({ ...good, holds }) } }), go = async (holds: Parameters<typeof seen>[0]) => { const x = w.add(spec); return ask(deps(seen(holds)), x.mint, "a", true); };
    expect((await go({ quoteSide: 4_500, tokenSide: 4_500 })).status).toBe("unfunded"); expect((await go({ quoteSide: 4_500, tokenSide: 30 })).status).toBe("refused"); expect((await go({ quoteSide: 30, tokenSide: 4_500 })).status).toBe("refused");
    expect(await go({ quoteSide: 100, tokenSide: 100 }), "73 % of $20,000 stay").toEqual({ status: "refused", reasons: [expect.stringMatching(/holds \$14,600.*at least \$25,000/)] }); expect(await go(null)).toEqual({ status: "unavailable", error: OWNERS_UNREAD }); expect(c.sent).toHaveLength(0);
    const p = { pool: "p", quoteUsd: 100, quoteSideUsd: 1, tokenSideUsd: 1, liquidityUsd: 2 } as PoolFact; expect(seenBy(p, { ...good, holds: { quoteSide: 30, tokenSide: 40 } })).toBe(true); expect(p).toMatchObject({ quoteSideUsd: 3_000, tokenSideUsd: 4_000, liquidityUsd: 7_000, stays: good }); expect(p.stays).toEqual(good);
    const plain = { pool: "p" } as PoolFact; expect(seenBy(plain, { ...good, holds: null }), "a running feed's, known by its address alone").toBe(true); expect(plain.stays).toEqual(good);
  });
  it("the check is told what the pool is like now: its price and what counts of its depth", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 900_000 }] }), told: unknown[] = []; await registerFeed(deps({ owners: { check: async (p, mark) => { told.push(p, mark); return w.look(p, good); } } }), mint, "a", true); expect(told).toEqual([pools[0], { price: expect.closeTo(0.01, 4), depth: 900_000 }]);
  });
  it("an owner's share that cannot be known: refused in plain words, and nobody is accused", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 900_000 }] }); expect(await ask(deps({ owners: owners({ [pools[0]!]: { one: 0.38, three: 0.3, seen: { one: 0.9, three: 0.82 } } }) }), mint, "a", true)).toEqual({ status: "refused", reasons: [expect.stringMatching(/^We could not find out who owns 52% of the pool .* no market can start from it\.$/)] });
  });
  it("cannot be read: neither a yes nor a no", async () => {
    const { mint } = w.add({ pools: [{ liq: 900_000 }] }); expect(await registerFeed(deps({ owners: owners({}) }), mint, "a")).toEqual({ status: "unavailable", error: OWNERS_UNREAD }); expect(c.sent).toHaveLength(0);
  });
  it("takes too long: the page is told to ask again, and nothing is sent", async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ["setTimeout", "clearTimeout", "Date"] });
    try { const { mint, pools } = w.add({ pools: [{ liq: 900_000 }] }), r = registerFeed(deps({ owners: owners({ [pools[0]!]: "slow" }) }), mint, "a"); await vi.advanceTimersByTimeAsync(OWNERS_WAIT_MS + 1); expect(await r).toEqual({ status: "unavailable", error: CHECKING }); expect(c.sent).toHaveLength(0); } finally { vi.useRealTimers(); }
  });
  it("somebody who has paid is not turned away by a small slip since the quote, but by a large one", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 900_000 }] }), at = (one: number, three: number) => ({ owners: owners({ [pools[0]!]: { one, three } }) });
    expect((await ask(deps(at(0.46, 0.19)), mint, "a", true)).status).toBe("refused"); expect((await registerFeed(deps(at(0.44, 0.19)), mint, "a")).status).toBe("refused"); expect(c.sent).toHaveLength(0);
    expect((await registerFeed(deps(at(0.46, 0.19)), mint, "a")).status).toBe("created");
  });
  it("somebody who has paid needs 18 % to stay without three owners: 17 % is still refused", async () => {
    const { mint, pools } = w.add({ pools: [{ liq: 900_000 }] }), at = (three: number) => ({ owners: owners({ [pools[0]!]: { one: 0.73, three } }) });
    expect((await registerFeed(deps(at(0.17)), mint, "a")).status).toBe("refused"); expect(c.sent).toHaveLength(0);
    expect((await registerFeed(deps(at(0.18)), mint, "a")).status).toBe("created");
  });
  it("somebody who has paid needs $22,500 in the pool, not the $25,000 of a quote", async () => {
    const under = w.add({ pools: [{ liq: 22_400 }] }).mint, at = w.add({ pools: [{ liq: 22_500 }] }).mint;
    expect((await ask(deps(), at, "a", true)).status).toBe("refused"); expect((await registerFeed(deps(), under, "a")).status).toBe("refused"); expect(c.sent).toHaveLength(0);
    expect((await registerFeed(deps(), at, "a")).status).toBe("created");
  });
  describe("a pool that we let in by name (PENGU, by-name.ts)", () => {
    const [[mint, named]] = Object.entries(namedPools()) as [[string, string[]]];
    it("a new feed on it: nobody is asked who owns it. A deeper pool of the same token that one owner can empty stays out", async () => {
      const x = w.add({ mint, pools: [{ liq: 2_000_000 }, { address: named[0], liq: 90_000 }, { address: named[1], dex: "ps", liq: 70_000 }] }), asked: string[] = [];
      expect((await registerFeed(deps({ owners: owners({ [x.pools[0]!]: bad }, asked) }), mint, "a")).status).toBe("created"); expect(asked).toEqual([x.pools[0]]); expect((feedEventsInMemo(c.sigs[0]!.memo) as FeedEvent[])[0]!.p.map((p) => p[1])).toEqual(named);
    });
    it("it skips the owner rule and nothing else: too thin, too young, or two of its feed's pools apart is refused as ever", async () => {
      const ask1 = async (p: object, q: object = {}) => { resetCollectCache(); w = new World(); w.add({ mint, pools: [{ address: named[0], liq: 900_000, ...p }, { address: named[1], dex: "ps", liq: 700_000, ...q }] }); return ask(deps({ owners: owners({}) }), mint, "a", true); };
      expect((await ask1({})).status).toBe("unfunded"); expect(await ask1({ liq: 12_000 }, { liq: 12_000 })).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/A market needs at least \$25,000/)] });
      expect(await ask1({ ageH: 3 }, { ageH: 3 })).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/at least 24 hours/)] });
      // its feed exists and sleeps: its two pools say different things now
      await ask1({ liq: 90_000 }, { liq: 70_000 }); expect((await registerFeed(deps({ owners: owners({}) }), mint, "a")).status).toBe("created"); expect((await ask1({ liq: 90_000 }, { liq: 70_000 })).status).toBe("ready"); expect(await ask1({ liq: 90_000 }, { liq: 70_000, price: 0.0104 })).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/do not agree/)] });
    });
    it("the running feed takes new markets, asleep or awake, also while the token services are used up; the same pools under another token do not", async () => {
      w.add({ mint, pools: [{ address: named[0], liq: 900_000 }] }); expect((await registerFeed(deps({ owners: owners({}) }), mint, "a")).status).toBe("created"); expect((await registerFeed(deps({ owners: owners({}) }), mint, "a", true)).status).toBe("ready");
      const push = (m: string) => { const a = c.accounts.get(deriveFeedKey(c.admin, c.set, m).publicKey.toBase58())!; a.data.writeBigUInt64LE(BigInt(c.slot), 24); a.data.writeBigUInt64LE(10_000_000n, 8); a.data.writeBigUInt64LE(10_000_000n, 512); }; push(mint);
      expect((await registerFeed(deps({ owners: owners({}) }), mint, "a", true)).status).toBe("ready"); resetCollectCache(); expect((await registerFeed(deps({ fetch: (async () => new Response("", { status: 500 })) as unknown as typeof fetch, owners: owners({}) }), mint, "a", true)).status).toBe("ready");
      resetCollectCache(); const y = w.add({ pools: [{ address: named[1], dex: "ps", liq: 900_000 }] }); expect((await registerFeed(deps({ owners: owners({ [named[1]!]: bad }) }), y.mint, "a", true)).status).toBe("refused");
    });
    it("... and when somebody does know who owns its pools, its feed is still not one that can be emptied; under another token, or with another pool, it is", () => {
      const e = (m: string, p: string[]) => ({ m, p: p.map((at) => ["wp", at, "SOL"]) }) as unknown as FeedEvent; expect(emptiable(e(mint, named), [], () => bad)).toBeNull();
      expect(emptiable(e(key(), named), [], () => bad)).not.toBeNull(); expect(emptiable(e(mint, [key()]), [], () => bad)).not.toBeNull();
    });
  });
  describe("a feed that exists", () => {
    const made = async (pools: Parameters<World["add"]>[0], mostPools: 2 | 3 = 2) => { const t0 = w.add(pools); expect((await registerFeed(deps({ cfg: { ...RULES.devnet, mostPools } }), t0.mint, "a")).status).toBe("created"); return t0; };
    /** pushed now, at the price of its pools */
    const push = (mint: string) => { const a = c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!, unit = 0.01 / 1e-9; a.data.writeBigUInt64LE(BigInt(c.slot), 24); a.data.writeBigUInt64LE(BigInt(Math.round(unit)), 8); a.data.writeBigUInt64LE(BigInt(Math.round(unit)), 512); };
    it("no new market when its pool can be emptied; a pool between the two lines keeps its yes", async () => {
      const { mint, pools } = await made({ pools: [{ liq: 900_000 }] }), at = (s: Stays) => deps({ owners: owners({ [pools[0]!]: s }) });
      for (const live of [false, true]) {
        if (live) push(mint);
        expect(await registerFeed(at(bad), mint, "a", true)).toEqual({ status: "refused", reasons: [expect.stringMatching(/33% to stay.*A price feed keeps its pools for good/)] });
        expect((await registerFeed(at({ one: 0.34, three: 0.11 }), mint, "a", true)).status).toBe("ready"); expect((await registerFeed(at({ one: 0.32, three: 0.31 }), mint, "a", true)).status).toBe("refused");
      }
      expect(KEPT_STAYS.stayOne).toBeLessThan(RULES.devnet.stayOne);
    });
    it("two pools: one that can be emptied is one too many. Three: two good ones are enough", async () => {
      const two = await made({ pools: [{ liq: 90_000 }, { dex: "m2", liq: 80_000 }] }); expect((await registerFeed(deps({ owners: owners({ [two.pools[0]!]: good, [two.pools[1]!]: bad }) }), two.mint, "a", true)).status).toBe("refused");
      const three = await made({ pools: [{ liq: 90_000 }, { dex: "m2", liq: 80_000 }, { dex: "rc", liq: 70_000 }] }, 3), is = (...s: Stays[]) => deps({ owners: owners(Object.fromEntries(three.pools.map((p, i) => [p, s[i]!]))) });
      expect((await registerFeed(is(good, good, bad), three.mint, "a", true)).status).toBe("ready"); expect((await registerFeed(is(good, bad, bad), three.mint, "a", true)).status).toBe("refused");
    });
    it("a pool of the feed that the lists of pools leave out today is looked at like the others", async () => {
      const x = await made({ pools: [{ liq: 90_000 }, { dex: "m2", liq: 80_000 }, { dex: "rc", liq: 70_000 }] }, 3), is = (...s: (Stays | Error)[]) => owners(Object.fromEntries(x.pools.map((p, i) => [p, s[i]!]))); push(x.mint);
      const without = (async (u: string, i?: RequestInit) => { const r = await w.fetch(u, i); return String(u).includes("dexscreener.com") ? new Response(JSON.stringify(((await r.json()) as { pairAddress: string }[]).filter((p) => p.pairAddress !== x.pools[2]))) : r; }) as typeof fetch;
      const now = async (o: Deps["owners"]) => { resetCollectCache(); return registerFeed(deps({ fetch: without, owners: o }), x.mint, "a", true); };
      expect(await now(is(bad, good, bad))).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/A price feed keeps its pools for good/)] }); expect((await now(is(good, bad, good))).status).toBe("ready");
      expect((await now(is(good, good, new UpstreamError("no")))).status).not.toBe("ready");
    });
    it("the token services are used up: the owners are asked for alone, now, and they decide", async () => {
      const { mint, pools } = await made({ pools: [{ liq: 900_000 }] }); push(mint); const none = (async () => new Response("", { status: 500 })) as unknown as typeof fetch, ask = (s: Stays | Error | "slow", asked: string[] = []) => { resetCollectCache(); return registerFeed(deps({ fetch: none, owners: owners({ [pools[0]!]: s }, asked) }), mint, "a", true); }, asked: string[] = [];
      expect((await ask(good, asked)).status).toBe("ready"); expect(asked).toEqual([pools[0]]); expect(await ask(bad)).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/A price feed keeps its pools for good/)] }); expect(await ask(new UpstreamError("no"))).toEqual({ status: "unavailable", error: OWNERS_UNREAD });
    });
    it("refused for its owners a minute ago, and the pool is a good one now: that is forgotten, also while the token services are away. What else refused it is remembered", async () => {
      const { mint, pools } = await made({ pools: [{ liq: 900_000 }] }); push(mint); const none = (async () => new Response("", { status: 500 })) as unknown as typeof fetch, ask = (s: Stays, f = none) => { resetCollectCache(); return registerFeed(deps({ fetch: f, owners: owners({ [pools[0]!]: s }) }), mint, "a", true); };
      expect((await ask(bad, w.fetch)).status).toBe("refused"); expect((await ask(good)).status).toBe("ready");
      // the feed's own price is far from its pool's: that stays said for some minutes, and the owners do not change it
      const price = c.accounts.get(deriveFeedKey(c.admin, c.set, mint).publicKey.toBase58())!.data, right = price.readBigUInt64LE(512); price.writeBigUInt64LE(20_000_000n, 512); const off = await ask(good, w.fetch); expect(off).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/more than 5% from the price/)] }); expect((await ask(bad, w.fetch)).status).toBe("refused"); expect(await ask(good)).toEqual(off);
      // both at once in the first look of all: both are said, and the other reason stands when the owners are good again
      resetRegistrar(); expect(await ask(bad, w.fetch)).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/One owner has most/), expect.stringMatching(/more than 5% from the price/)] }); expect(await ask(good)).toEqual(off);
      // the price is right again and a look has seen it: nothing is left of the refusal
      price.writeBigUInt64LE(right, 512); expect((await ask(good, w.fetch)).status).toBe("ready"); expect((await ask(good)).status).toBe("ready");
    });
    it("a running feed is not waved through when the owners cannot be read", async () => {
      const { mint } = await made({ pools: [{ liq: 900_000 }] }); push(mint); expect(await registerFeed(deps({ owners: owners({}) }), mint, "a", true)).toEqual({ status: "unavailable", error: OWNERS_UNREAD });
    });
  });
});
