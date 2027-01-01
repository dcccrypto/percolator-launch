// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { collectFacts, decodeMint, MAX_BYTES, poolDex, quoteAtPrice, resetCollectCache, SLICE, UpstreamError, failedName } from "@/lib/feeds/collect";
import { searchTokens } from "@/lib/feeds/tokens";
import { judge, RULES } from "@/lib/feeds/rules";
import { QUOTES, SOL_MINT, USDC_MINT } from "@/lib/feeds/user-policy";
import moreFx from "../live/fixtures/more-pools.json";
import userFx from "../live/fixtures/user-pools.json";
import { World, NOW, key, mintData, poolData, programOf } from "./world";

let w: World;
beforeEach(() => { resetCollectCache(); w = new World(); });

describe("pool identity comes from the chain", () => {
  it.each(["wp", "rc", "r4", "rl", "ps", "md", "m2"])("%s: owner program and both mints, either order", (dex) => {
    const mint = key(), owner = programOf(dex);
    const read = (data: Buffer, o = owner) => poolDex({ owner: o, data: data.subarray(0, SLICE) }, mint, SOL_MINT);
    expect(read(poolData(dex, mint, SOL_MINT))).toBe(dex);
    expect(read(poolData(dex, SOL_MINT, mint))).toBe(dex);
    expect(read(poolData(dex, mint, USDC_MINT))).toBeNull();
    expect(read(poolData(dex, key(), SOL_MINT))).toBeNull();
    expect(read(poolData(dex, mint, SOL_MINT), key())).toBeNull();
    expect(read(Buffer.alloc(8))).toBeNull();
  });
  /** [dex, what is wrong, how] */
  const DEAD: [string, string, (d: Buffer) => Buffer][] = [
    ["r4", "swaps off (status 1)", (d) => { d[0] = 1; return d; }], ["r4", "a status that only starts with 6", (d) => { d[3] = 1; return d; }],
    ["rc", "no pool account", (d) => { d.fill(0, 0, 8); return d; }], ["rc", "swaps off", (d) => { d[329] = 4; return d; }],
    ["ps", "150 bytes and no pool", (d) => Buffer.from(d.subarray(0, 150)).fill(0, 0, 8)], ["ps", "a size no pool has", (d) => Buffer.from(d.subarray(0, 299))],
    ["rl", "swaps off", (d) => { d[389] = 16; return d; }], ["rl", "no liquidity at the price", (d) => d.fill(0, 237, 253)],
    ["wp", "no liquidity at the price", (d) => d.fill(0, 49, 65)], ["wp", "another account of the program", (d) => { d[0] = 1; return d; }],
    ["md", "swaps off", (d) => { d[82] = 1; return d; }], ["m2", "swaps off", (d) => { d[481] = 1; return d; }],
    ["m2", "no liquidity at the price", (d) => d.fill(0, 360, 376)], ["m2", "priced by another rule", (d) => { d[484] = 2; return d; }],
  ];
  it.each(DEAD)("%s that a price server cannot read is no pool: %s", (dex, _what, spoil) => {
    const mint = key(), read = (data: Buffer) => poolDex({ owner: programOf(dex), data }, mint, SOL_MINT);
    expect(read(poolData(dex, mint, SOL_MINT))).toBe(dex); expect(read(spoil(poolData(dex, mint, SOL_MINT)))).toBeNull();
  });
  it("drops a pool DexScreener names that the chain does not confirm", async () => {
    const t = w.add({ pools: [
      { liq: 900_000, account: { owner: key(), data: poolData("wp", key(), QUOTES.SOL.mint) } },
      { liq: 800_000, account: null },
      { liq: 30_000, flipped: true },
    ] });
    const [f] = await collectFacts([t.mint], w.fetch);
    expect(f!.pools.map((p) => p.pool)).toEqual([t.pools[2]]);
    expect(f!.pools[0]!.priceUsd).toBeCloseTo(0.01);
    expect(f!.pools[0]!.quoteSideUsd).toBeCloseTo(15_000);
  });
  // live-test-1225, 26 Dec: the orders of a token whose pool keeps its money far from the price are all refused, so its market must not be let in for what the vaults hold
  it.each(["wp", "rl", "m2"])("%s: only the SOL that lies at the price counts, on either side of the pool", async (dex) => {
    const bits = dex === "m2" ? 64n : 0n, root = 1n << 63n; // the root of the price is 1/2: 40 SOL at the price are a liquidity of 80 as the second token, of 20 as the first
    for (const [first, liquidity] of [[false, 80_000_000_000n], [true, 20_000_000_000n]] as const) {
      const mint = key(), data = first ? poolData(dex, SOL_MINT, mint, [liquidity << bits, root]) : poolData(dex, mint, SOL_MINT, [liquidity << bits, root]), account = { owner: programOf(dex), data };
      expect(quoteAtPrice(account, "SOL")).toBe(40);
      w.add({ mint, pools: [{ dex, liq: 900_000, account }] }); const [f] = await collectFacts([mint], w.fetch);
      expect(f!.pools[0]!.quoteSideUsd).toBeCloseTo(4_000); const v = judge(f!, RULES.devnet, NOW);
      expect(v.status).toBe("refused"); expect(v.reasons.join(" ")).toMatch(/No pool holds at least \$5,500 on each side near the price/);
      // 1,000 times as much at the price: then it is the vault that says how much
      const deep = first ? poolData(dex, SOL_MINT, mint, [(liquidity * 1000n) << bits, root]) : poolData(dex, mint, SOL_MINT, [(liquidity * 1000n) << bits, root]);
      resetCollectCache(); const w2 = new World(); w2.add({ mint, pools: [{ dex, liq: 900_000, account: { ...account, data: deep } }] }); const [g] = await collectFacts([mint], w2.fetch);
      expect(g!.pools[0]!.quoteSideUsd).toBeCloseTo(450_000); expect(judge(g!, RULES.devnet, NOW).status).toBe("ok"); resetCollectCache();
    }
    expect(quoteAtPrice({ owner: programOf(dex), data: poolData(dex, key(), SOL_MINT, [1n << 100n, 0n]) }, "SOL")).toBe(0);
  });
  // the numbers are what the price servers' own code (percolator-oracle-keeper 37c148f, pushfeed/sources/pool.ts `depth`) says for these accounts as they were on mainnet
  it("real pools: the same dollars at the price as the price servers count", () => {
    const more = moreFx.pools as unknown as { dex: string; pool: string; poolData: string }[], user = userFx as unknown as Record<string, { account: { data: string } }>, bytes = (x: string) => Buffer.from(x, "base64");
    const pool = (at: string) => bytes(more.find((p) => p.pool.startsWith(at))!.poolData);
    expect(quoteAtPrice({ owner: programOf("wp"), data: pool("C1MgLo") }, "SOL")).toBe(34065.413164034);
    expect(quoteAtPrice({ owner: programOf("m2"), data: pool("7FZSue") }, "SOL")).toBe(327.989290945);
    expect(quoteAtPrice({ owner: programOf("rl"), data: bytes(user.clmm_trump_usdc!.account.data) }, "USDC")).toBe(225230.003475);
    expect(quoteAtPrice({ owner: programOf("rl"), data: bytes(user.clmm_ray_sol!.account.data) }, "SOL")).toBe(54518.110697534); // SOL is the pool's first token
  });
  it("the pools without such a range are counted by their vaults", () => { for (const dex of ["rc", "r4", "ps"]) expect(quoteAtPrice({ owner: programOf(dex), data: poolData(dex, key(), SOL_MINT) }, "SOL")).toBeNull(); });
  it("reads a mint only from a token program's mint account", () => {
    const owner = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
    expect(decodeMint({ owner, data: mintData(9, true, false) })).toEqual({ decimals: 9, mintable: true, freezable: false, traps: [] });
    expect(decodeMint({ owner: key(), data: mintData() })).toBeNull();
    expect(decodeMint({ owner, data: Buffer.alloc(165, 1) })).toBeNull();
  });
});

describe("Token-2022: what an extension lets the issuer do", () => {
  const T22 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
  /** a Token-2022 mint with these extensions: [type, data] */
  const mint22 = (...ext: [number, Buffer][]) => Buffer.concat([mintData(), Buffer.alloc(83), Buffer.from([1]), ...ext.flatMap(([t, d]) => { const h = Buffer.alloc(4); h.writeUInt16LE(t, 0); h.writeUInt16LE(d.length, 2); return [h, d]; })]);
  const traps = (...ext: [number, Buffer][]) => decodeMint({ owner: T22, data: mint22(...ext).subarray(0, SLICE) })!.traps!;
  const zero = (n: number) => Buffer.alloc(n), set = (n: number, at = 0) => { const b = Buffer.alloc(n); b[at] = 7; return b; };
  it.each<[string, number, Buffer, RegExp]>([
    ["transfer fee: a rate", 1, set(108, 106), /fee on every transfer/], ["transfer fee: a key that can set one", 1, set(108, 0), /fee on every transfer/], ["frozen from the start", 6, Buffer.from([2]), /frozen/],
    ["not transferable", 9, zero(0), /cannot be transferred/], ["interest", 10, zero(52), /units/], ["permanent delegate", 12, set(32, 5), /out of anybody's wallet/], ["transfer hook", 14, set(64, 40), /own program/],
    ["a key that can set a hook", 14, set(64, 1), /own program/], ["scaled amounts", 25, zero(56), /units/], ["pausable", 26, set(33, 1), /paused/], ["one nobody knows yet", 99, zero(8), /does not know/],
  ])("%s", (_n, type, data, why) => {
    expect(traps([type, data])).toEqual([expect.stringMatching(why)]);
    expect(traps([18, set(64)], [19, set(300)], [type, data])).toHaveLength(1); // also behind the harmless ones
  });
  it("switched off for good, or only a name, is no trap", () => {
    expect(traps()).toEqual([]);
    expect(traps([18, set(64)], [19, set(400)], [3, set(32)])).toEqual([]);
    expect(traps([1, zero(108)], [6, Buffer.from([1])], [12, zero(32)], [14, zero(64)], [26, zero(33)])).toEqual([]);
  });
  it("a list that is cut off or broken is a trap, never a pass", () => {
    expect(traps([19, set(3_000)], [12, set(32)])).toHaveLength(1);
    expect(decodeMint({ owner: T22, data: mint22([12, set(32)]).subarray(0, 190) })!.traps).toHaveLength(1);
  });
  it("refuses the token in one sentence", async () => {
    const { mint } = w.add({ account: { owner: T22, data: mint22([12, set(32)]) } });
    expect((await searchTokens(mint, RULES.devnet, w.fetch, NOW))[0]!.check).toMatchObject({ status: "refused", reasons: ["This token lets one key take tokens out of anybody's wallet. That would not be fair to traders."] });
  });
});

describe("outside services", () => {
  it("get only the mint or the search text, and answers are cached", async () => {
    const t = w.add({ symbol: "ABC" });
    await collectFacts([t.mint], w.fetch);
    const n = w.requests.length;
    await collectFacts([t.mint], w.fetch);
    expect(w.requests.length).toBe(n);
    for (const r of w.requests.filter((r) => !r.body)) expect(r.headers).toBeUndefined();
  });
  it("an error or an oversized answer is an UpstreamError, and is not cached", async () => {
    const t = w.add();
    const down: typeof fetch = async () => new Response("no", { status: 429 });
    const huge: typeof fetch = async () => new Response("[" + " ".repeat(MAX_BYTES) + "]");
    await expect(collectFacts([t.mint], down)).rejects.toBeInstanceOf(UpstreamError);
    await expect(collectFacts([t.mint], huge)).rejects.toThrow(/too large/);
    await new Promise((r) => setTimeout(r, 1500)); // the 429 retries still in flight are shared, not cached
    await expect(collectFacts([t.mint], w.fetch)).resolves.toHaveLength(1);
  });
});

describe("rate limits", () => {
  it("one 429 is retried", async () => {
    const t = w.add();
    const seen = new Set<string>();
    const flaky: typeof fetch = (input, init) => (seen.has(String(input)) ? w.fetch(input, init) : (seen.add(String(input)), Promise.resolve(new Response("", { status: 429 }))));
    await expect(collectFacts([t.mint], flaky)).resolves.toHaveLength(1);
  });
});

describe("token search", () => {
  it("one token that cannot be looked up does not fail the list", async () => {
    const bad = w.add({ symbol: "AAA1" }), good = w.add({ symbol: "AAA2" });
    const f: typeof fetch = (input, init) => (String(input).includes(`/solana/${bad.mint}`) ? Promise.resolve(new Response("", { status: 500 })) : w.fetch(input, init));
    const res = await searchTokens("aaa", RULES.devnet, f, NOW);
    expect(res.find((r) => r.mint === good.mint)!.check.status).toBe("ok");
    expect(res.find((r) => r.mint === bad.mint)!.check).toMatchObject({ status: "refused", reasons: [expect.stringContaining("could not be checked")] });
    await expect(collectFacts([bad.mint], f)).rejects.toBeInstanceOf(UpstreamError); // the registrar never judges on half the facts
  });
  it("gives no pool sum, not $0, for a token whose list of pools could not be read", async () => {
    const t = w.add({});
    const f = (async (u: string, i?: RequestInit) => (String(u).includes("dexscreener") ? new Response("no", { status: 500 }) : w.fetch(u, i))) as typeof fetch;
    expect((await searchTokens(t.mint, RULES.devnet, f, NOW))[0]).toMatchObject({ liquidityUsd: null, check: { status: "refused" } });
    resetCollectCache();
    expect((await searchTokens(key(), RULES.devnet, w.fetch, NOW))[0]!.liquidityUsd).toBe(0); // no pool at all is read as none
    resetCollectCache();
    const bare = w.add({ symbol: "BARE", verified: false, pools: [] }); // its name cannot be checked, its pools were read: there are none
    const g = (async (u: string, i?: RequestInit) => (String(u).includes("query=verified") ? new Response("no", { status: 500 }) : w.fetch(u, i))) as typeof fetch;
    expect((await searchTokens(bare.mint, RULES.devnet, g, NOW))[0]).toMatchObject({ liquidityUsd: 0, check: { status: "refused" } });
  });
  it("returns verified first, flags a copycat, and explains a refusal", async () => {
    const fake = w.add({ symbol: "$WIF", verified: false, pools: [{ liq: 8_200 }] });
    const real = w.add({ symbol: "WIF" });
    const res = await searchTokens("wif", RULES.devnet, w.fetch, NOW);
    expect(res.map((r) => r.mint)).toEqual([real.mint, fake.mint]);
    expect(res[0]).toMatchObject({ symbol: "WIF", decimals: 6, liquidityUsd: 200_000, holders: 1234, ageHours: 1000, check: { status: "ok", tier: "standard", flags: [], reasons: [] } });
    expect(res[1]!.check).toMatchObject({ status: "refused", flags: ["copycat", "unverified"] });
    expect(res[1]!.check.reasons[0]).toContain("$8,200");
    // asked by mint: the verified namesake is found with a symbol search
    resetCollectCache();
    expect((await searchTokens(fake.mint, RULES.devnet, w.fetch, NOW))[0]!.check.flags).toContain("copycat");
  });
  it("answers for a mint nobody knows, and returns at most 6", async () => {
    const [r] = await searchTokens(key(), RULES.devnet, w.fetch, NOW);
    expect(r!.check.status).toBe("refused");
    for (let i = 0; i < 12; i++) w.add({ symbol: `MANY${i}` });
    expect(await searchTokens("many", RULES.devnet, w.fetch, NOW)).toHaveLength(6);
  });
});

describe("busy services", () => {
  afterEach(() => { vi.useRealTimers(); });
  it("lookups that arrive while one is on its way go together in the next", async () => {
    const mints = Array.from({ length: 6 }, () => w.add().mint), first = collectFacts([mints[0]!], w.fetch);
    const facts = (await Promise.all([first, ...mints.slice(1).map((m) => collectFacts([m], w.fetch))])).map(([f]) => f!.mint);
    expect(facts).toEqual(mints);
    expect(w.requests.filter((r) => r.url.includes("/v2/search")).length).toBeLessThanOrEqual(2);
  });
  it("a search asks Jupiter once, plus one verified list an hour, however many unverified tokens it finds", async () => {
    for (let i = 0; i < 8; i++) w.add({ symbol: `DOG${i}`, verified: false });
    w.add({ symbol: "DOG3" });
    const res = await searchTokens("dog", RULES.devnet, w.fetch, NOW);
    expect(res.filter((t) => t.check.flags.includes("copycat")).map((t) => t.symbol)).toEqual(["DOG3"]);
    expect(w.requests.filter((r) => r.url.includes("jup.ag")).map((r) => new URL(r.url).pathname).sort()).toEqual(["/tokens/v2/search", "/tokens/v2/tag"]);
  });
  it("answers with the last good facts for 2 minutes when a service refuses, then says it cannot check", async () => {
    vi.useFakeTimers({ now: NOW, shouldAdvanceTime: true, advanceTimeDelta: 200 });
    const { mint } = w.add();
    let down = false;
    const f: typeof fetch = async (u, i) => (down && String(u).includes("jup.ag") ? new Response("busy", { status: 500 }) : w.fetch(u, i));
    const [first] = await collectFacts([mint], f);
    down = true;
    vi.setSystemTime(NOW + 100_000);
    expect((await collectFacts([mint], f))[0]).toEqual(first);
    vi.setSystemTime(NOW + 125_000);
    await expect(collectFacts([mint], f)).rejects.toThrow(UpstreamError);
  });
});

describe("which pools are looked at", () => {
  const real = { liq: 3_000_000 };
  it.each([
    ["8 pools filled with the token alone", 8, { liq: 9_000_000, quoteUsd: 1 }],
    ["29 pools filled with the token alone", 29, { liq: 9_000_000, quoteUsd: 1 }],
    ["40 pools filled with the token alone (more than are checked)", 40, { liq: 9_000_000, quoteUsd: 1 }],
    ["8 deeper pools of a dex we do not read", 8, { liq: 9_000_000, account: { owner: key(), data: Buffer.alloc(700) } }],
  ])("%s do not hide the real one", async (_n, n, junk) => {
    const { mint, pools } = w.add({ pools: [...Array.from({ length: n }, () => junk), real] });
    const [facts] = await collectFacts([mint], w.fetch);
    const v = judge(facts!, RULES.devnet, NOW);
    expect(v).toMatchObject({ status: "ok", liquidityUsd: 3_000_000 });
    expect(v.pools.map((p) => p.pool)).toEqual([pools.at(-1)]);
  });
});

describe("copied names", () => {
  it("look-alike letters and a market's unit prefix are flagged copycat", async () => {
    const real = w.add({ symbol: "BONK", price: 0.00001 });
    const fake = (symbol: string, price = 0.00001) => w.add({ symbol, price, verified: false }).mint;
    const copies = [fake("\u0412ONK"), fake("B\u039fN\u039a"), fake("b\u043enk"), fake("B\u00d3NK"), fake("BONK\u200b"), fake("1MBONK", 10), fake("1\u041cBONK", 10)];
    copies.push(fake("\u15f7O\u144eK"), fake("B0NK"), fake("b0nk"), fake("\u0299\u1d0f\u0274\u1d0b"), fake("\u13f4ONK"), fake("\ua4d0\ua4f3\ua4e0\ua4d7"), fake("1MB0NK", 10));
    const honest = [fake("BONKX"), fake("BANK"), fake("\u041f\u0423\u0422\u0418\u041d"), fake("1000BONK", 10), real.mint];
    const facts = await collectFacts([...copies, ...honest], w.fetch);
    expect(facts.map((f) => f.copycat)).toEqual([...copies.map(() => true), ...honest.map(() => false)]);
  });
});

describe("account bytes", () => {
  it("a mint that was never initialised is not a token", () => {
    const data = mintData(); data[45] = 0;
    expect(decodeMint({ owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data })).toBeNull();
  });
  it("a pool program's account of another size is not a pool", () => {
    const mint = key(), data = Buffer.concat([poolData("wp", mint, SOL_MINT), Buffer.alloc(1)]).subarray(0, 400);
    expect(poolDex({ owner: programOf("wp"), data }, mint, SOL_MINT)).toBeNull();
  });
});

describe("the Jupiter key", () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
  it("is ignored when it is no header value, and only that is logged, once", async () => {
    vi.stubEnv("JUPITER_API_KEY", "abc\nSECRETKEY123");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const t = w.add();
    await collectFacts([t.mint], w.fetch);
    const asked = w.requests.filter((r) => r.url.includes("jup.ag"));
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.map((r) => [new URL(r.url).host, r.headers])).toEqual(asked.map(() => ["lite-api.jup.ag", undefined]));
    resetCollectCache();
    await collectFacts([t.mint], w.fetch);
    expect(log.mock.calls).toEqual([["[lean-feeds] JUPITER_API_KEY is not a usable header value; it is ignored"]]);
  });
  it("a good one is trimmed and sent", async () => {
    vi.stubEnv("JUPITER_API_KEY", "  k-123 \n");
    await collectFacts([w.add().mint], w.fetch);
    expect(w.requests.find((r) => r.url.includes("jup.ag"))).toMatchObject({ url: expect.stringContaining("https://api.jup.ag/"), headers: { "x-api-key": "k-123" } });
  });
});

describe("what a log may say about a failed service", () => {
  it("the host and the status, and never another message", () => {
    expect(failedName(new UpstreamError("lite-api.jup.ag: status 429"))).toBe("lite-api.jup.ag: status 429");
    expect(failedName(new UpstreamError("lite-api.jup.ag: bad header SECRET"))).toBe("UpstreamError");
    expect(failedName(new TypeError("SECRET"))).toBe("TypeError");
  });
});
