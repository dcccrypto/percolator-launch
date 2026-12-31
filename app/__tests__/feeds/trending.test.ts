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
