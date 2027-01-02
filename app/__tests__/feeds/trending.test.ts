// @vitest-environment node
/** F34: the trending tokens that can have a market, with what the list shows of each */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetCollectCache } from "@/lib/feeds/collect";
import { RULES, type Stays } from "@/lib/feeds/rules";
import { OWNERS_LOOK_MS, qualifyingTokens, searchTokens } from "@/lib/feeds/tokens";
import { NOW, World } from "./world";

const known = vi.hoisted(() => ({ of: new Map<string, unknown>() }));
vi.mock("@/lib/feeds/owners", async (o) => ({ ...(await o<object>()), knownStays: (p: string) => known.of.get(p) }));

let w: World;
beforeEach(() => { known.of.clear(); resetCollectCache(); w = new World(); });

describe("trending tokens", () => {
  it("each carries its price, its 24 h change and the money in its pools; one that cannot have a market is not listed", async () => {
    const up = w.add({ symbol: "UP", price: 0.01 }).mint, quiet = w.add({ symbol: "QUIET", price: 0.01 }).mint;
    w.add({ symbol: "THIN", pools: [{ liq: 4_000 }] });
    w.tokens[0]!.stats24h = { priceChange: 12.5 };
    const list = await qualifyingTokens(RULES.devnet, w.fetch, NOW);
    expect(list.map((t) => [t.mint, t.priceUsd, t.change24h])).toEqual([[up, 0.01, 12.5], [quiet, 0.01, null]]);
    expect(list.every((t) => t.liquidityUsd > 0)).toBe(true);
  });
  it("one that could not be checked is named, so that a list from before can keep it (launch#4242)", async () => {
    const up = w.add({ symbol: "UP", price: 0.01 }).mint, dark = w.add({ symbol: "DARK", price: 0.01 }).mint, whole = await qualifyingTokens(RULES.devnet, w.fetch, NOW);
    expect(whole.partial ?? false).toBe(false); expect(whole.unchecked ?? []).toEqual([]); resetCollectCache();
    const f = (async (url: string, init?: RequestInit) => (String(url).includes(dark) && !String(url).includes(up) ? new Response("no", { status: 503 }) : w.fetch(url as never, init as never))) as typeof w.fetch;
    const part = await qualifyingTokens(RULES.devnet, f, NOW); expect(part.partial).toBe(true); expect(part.unchecked).toEqual([dark]); expect(part.map((t) => t.mint)).toEqual([up]);
  });
  it("one whose pool one owner can empty is not offered; one that cannot be read, or takes too long, is not known yet and named so: the next list has it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const of: Record<string, Stays | "slow"> = {}, add = (symbol: string, s?: Stays | "slow") => { const t = w.add({ symbol, pools: [{ liq: 900_000 }] }); if (s) of[t.pools[0]!] = s; return t.mint; };
      const good = add("GOOD", { one: 0.7, three: 0.4 }), unread = add("UNREAD"), slow = add("SLOW", "slow"); add("BAD", { one: 0.07, three: 0.02 });
      const r = qualifyingTokens(RULES.devnet, w.fetch, NOW, (p) => (of[p] === "slow" ? new Promise(() => {}) : of[p] ? Promise.resolve(w.look(p, of[p] as Stays)) : Promise.reject(new Error("no node"))));
      await vi.advanceTimersByTimeAsync(OWNERS_LOOK_MS + 1); expect((await r).map((t) => t.mint)).toEqual([good]); expect((await r).partial).toBe(true); expect([...(await r).unchecked!].sort()).toEqual([unread, slow].sort());
    } finally { vi.useRealTimers(); }
  });
  it("one whose pool holds less than the token services say is not offered", async () => {
    const full = w.add({ symbol: "FULL", pools: [{ liq: 900_000 }] }), gone = w.add({ symbol: "GONE", pools: [{ liq: 900_000 }] }), odd = w.add({ symbol: "ODD", pools: [{ liq: 900_000 }] }), good = { one: 0.7, three: 0.4 };
    const r = await qualifyingTokens(RULES.devnet, w.fetch, NOW, async (p) => (p === gone.pools[0] ? { ...good, holds: { quoteSide: 45, tokenSide: 45 } } : p === odd.pools[0] ? { ...good, holds: null } : w.look(p, good))); expect(r.map((t) => t.mint)).toEqual([full.mint]); expect(r.unchecked).toEqual([odd.mint]);
  });
  it("a search asks nobody who owns a pool, but says what is known already", async () => {
    const { pools } = w.add({ symbol: "KNOWN", pools: [{ liq: 900_000 }] }), search = async () => (await searchTokens("KNOWN", RULES.devnet, w.fetch, NOW))[0]!.check;
    expect((await search()).status).toBe("ok"); known.of.set(pools[0]!, { one: 0.07, three: 0.02 });
    expect(await search()).toMatchObject({ status: "refused", reasons: [expect.stringMatching(/^One owner has most of the pool/)] });
  });
});

/** the list goes further down today's tokens until enough without a price feed pass: the rules are the same for every one of them */
describe("trending tokens further down the list", () => {
  const good = (symbol: string) => w.add({ symbol, pools: [{ liq: 900_000 }] }).mint, thin = (symbol: string) => w.add({ symbol, pools: [{ liq: 4_000 }] }).mint;
  const askedOf = () => new Set(w.requests.filter((r) => r.url.includes("dexscreener")).map((r) => r.url.split("/").pop()!));

  it("looks past the first 16 until 6 without a feed pass, and asks for no more than that part", async () => {
    const withFeed = [good("F1"), good("F2"), good("F3")], first = good("A"); for (let i = 0; i < 12; i++) thin(`T${i}`);
    const later = Array.from({ length: 8 }, (_, i) => good(`L${i}`)), lateThin = thin("LATETHIN"); for (let i = 0; i < 3; i++) thin(`U${i}`); for (let i = 0; i < 30; i++) good(`X${i}`);
    const r = await qualifyingTokens(RULES.devnet, w.fetch, NOW, undefined, new Set(withFeed)), got = r.map((t) => t.mint);
    expect(got.filter((m) => !withFeed.includes(m)).sort()).toEqual([first, ...later].sort());
    expect(got).not.toContain(lateThin); // further down is judged by the same rule
    expect(askedOf().size).toBe(28); expect(r.partial ?? false).toBe(false);
  });
  it("stops in the first part when that has enough", async () => {
    for (let i = 0; i < 40; i++) good(`G${i}`);
    expect((await qualifyingTokens(RULES.devnet, w.fetch, NOW, undefined, new Set())).length).toBe(12); expect(askedOf().size).toBe(16);
  });
  it("with more passing than the list holds, those with a feed make room", async () => {
    const withFeed = Array.from({ length: 10 }, (_, i) => good(`F${i}`)), without = Array.from({ length: 6 }, (_, i) => good(`N${i}`));
    const got = (await qualifyingTokens(RULES.devnet, w.fetch, NOW, undefined, new Set(withFeed))).map((t) => t.mint);
    expect(got.length).toBe(12); for (const m of without) expect(got).toContain(m);
  });
  it("a later part that fails leaves the first standing, and what was not looked at is named", async () => {
    const first = good("A"); for (let i = 0; i < 15; i++) thin(`T${i}`); const rest = Array.from({ length: 5 }, (_, i) => good(`L${i}`));
    let accounts = 0;
    const f = (async (url: string, init?: RequestInit) => (String(url).includes("solana") && !String(url).includes("jup") && !String(url).includes("dexscreener") && ++accounts > 1 ? new Response("no", { status: 503 }) : w.fetch(url as never, init as never))) as typeof w.fetch;
    const r = await qualifyingTokens(RULES.devnet, f, NOW, undefined, new Set());
    expect(r.map((t) => t.mint)).toEqual([first]); expect(r.partial).toBe(true); expect([...r.unchecked!].sort()).toEqual([...rest].sort());
  });
  it("asks no further when the node answers none of the questions about who owns the pools", async () => {
    for (let i = 0; i < 40; i++) good(`G${i}`);
    let asked = 0;
    const r = await qualifyingTokens(RULES.devnet, w.fetch, NOW, async () => { asked++; throw new Error("no node"); }, new Set());
    expect(r).toEqual([]); expect(r.partial).toBe(true); expect(asked).toBeLessThanOrEqual(32); expect(askedOf().size).toBe(16); expect(r.unchecked!.length).toBe(40);
  });
  it("says so when it goes past the first part, and only then", async () => {
    for (let i = 0; i < 40; i++) good(`G${i}`);
    const far = vi.fn(), look = qualifyingTokens as unknown as (...a: unknown[]) => Promise<unknown>;
    await look(RULES.devnet, w.fetch, NOW, undefined, new Set(), far); expect(far).not.toHaveBeenCalled();
    resetCollectCache(); w = new World(); const withFeed = Array.from({ length: 16 }, (_, i) => good(`F${i}`)); good("N");
    await look(RULES.devnet, w.fetch, NOW, undefined, new Set(withFeed), far); expect(far).toHaveBeenCalled();
  });
  it("asks no further when not one token of a part could be checked", async () => {
    for (let i = 0; i < 40; i++) good(`G${i}`);
    const pools = new Set<string>();
    const f = (async (url: string, init?: RequestInit) => { if (!String(url).includes("dexscreener")) return w.fetch(url as never, init as never); pools.add(String(url).split("/").pop()!); return new Response("no", { status: 502 }); }) as typeof w.fetch;
    const r = await qualifyingTokens(RULES.devnet, f, NOW, undefined, new Set());
    expect(r).toEqual([]); expect(r.unchecked!.length).toBe(40); expect(pools.size).toBe(16);
  });
});
