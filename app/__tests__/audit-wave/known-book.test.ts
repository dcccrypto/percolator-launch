/** The rule of lib/engine/addons/views/known-names.ts by itself: what is known of one market after answers in any order. On the page and in the file: known-names.test.tsx */
import { expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { drawn, forgetNames, known, learn, unitOf, type Known } from "@/lib/engine/addons/views/known-names";
import type { KnownName } from "@/lib/engine/addons/views/market-names";

const SEED = Number(process.env.SEED ?? 1);
const rng = (seed: number) => { let a = (seed * 0x9e3779b1) >>> 0; const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T,>(l: readonly T[]): T => l[Math.floor(f() * l.length)]! }; };

it("20,000 sequences of answers, in any order: what stands there follows from all that was said, not from the order it came in", () => {
  const N = (name: string, unitExp: number | null = -6): KnownName => ({ name, mint: null, unitExp });
  for (let s = 0; s < 20_000; s++) {
    const R = rng(SEED * 100_000 + s), book: Known = new Map(), k = "m", said: { what: string; n: KnownName | null; ask: number }[] = [];
    for (const ask of Array.from({ length: 6 }, (_, i) => i + 1).sort(() => (R.chance(0.3) ? 1 : -1))) {
      const what = R.pick(["name", "name", "no name", "contradiction", "nowhere", "short", "old copy", "old copy, contradiction"] as const), old = what.startsWith("old copy"), n = what === "name" || what === "old copy" ? N(R.pick(["RAY", "WIF"])) : what === "no name" ? N("Older market", -9) : null, before = book.get(k);
      learn(book, ask, [k], new Map(n ? [[k, n]] : []), new Set(what === "short" || old ? [k] : []), new Set(what.endsWith("contradiction") ? [k] : [])); if (what !== "short") said.push({ what, n, ask });
      const read = said.filter((x) => ["name", "no name", "contradiction"].includes(x.what)).sort((a, b) => b.ask - a.ask)[0], copy = said.filter((x) => x.what.startsWith("old copy")).sort((a, b) => b.ask - a.ask)[0], want = read ? read.n : copy ? copy.n : said.length ? null : undefined, now = book.get(k);
      expect(now?.n, `sequence ${s}: ${said.map((x) => `${x.ask} ${x.what}`).join()}`).toBe(want);
      // what stood there goes only when an answer that had read the market says so
      if (before?.n && before.ask >= 1 && now!.n !== before.n) expect(["name", "no name", "contradiction"]).toContain(what);
    }
  }
});
it("a name that the list of markets gave before anybody was asked counts more than an older copy of the token list", () => {
  forgetNames(); const at = Keypair.generate().publicKey, k = at.toBase58(), book: Known = new Map(), says = (ask: number, name: string, old: boolean) => learn(book, ask, [k], new Map([[k, { name, mint: null, unitExp: -6 }]]), new Set(old ? [k] : []), new Set());
  drawn({ address: at, asset: "WIF", unitExp: -6, label: "WIF" } as never, []); book.set(k, known(k)!); says(5, "RAY", true); expect(book.get(k)!.n!.name).toBe("WIF"); says(6, "RAY", false); expect(book.get(k)!.n!.name).toBe("RAY");
});
it("what is drawn is kept as it stands there: with its short address, and a unit never goes to another token", () => {
  forgetNames(); const at = Keypair.generate().publicKey, k = at.toBase58(), it_ = (asset: string | null, unitExp: number | null, mint = asset) => ({ address: at, asset, mint, unitExp, official: false, label: asset ?? "Market 7xKq…1a" }) as never;
  expect(drawn(it_("WIF", -9), [it_("WIF", -9), it_("WIF", -9)])).toBe(`WIF · ${k.slice(0, 4)}`); expect(known(k)!.n).toEqual({ name: `WIF · ${k.slice(0, 4)}`, mint: "WIF", unitExp: -9 });
  expect(drawn(it_(null, null))).toBe("Market 7xKq…1a"); expect(known(k)!.n!.name).toBe(`WIF · ${k.slice(0, 4)}`); drawn(it_("WIF", null), []); expect(unitOf(k)).toBe(-9); drawn(it_("BONK", null), []); expect(unitOf(k)).toBeNull();
  // no name, only how it counts: that is no answer, and is kept when nobody knows the name
  forgetNames(); drawn(it_(null, -9)); expect(known(k)!.n).toBeUndefined(); expect(unitOf(k)).toBe(-9); const book: Known = new Map([[k, known(k)!]]); learn(book, 1, [k], new Map(), new Set(), new Set()); expect(book.get(k)).toMatchObject({ n: null, unit: -9 });
  // an older copy in which two relays contradict each other leaves it, an answer that had read the market takes it away
  learn(book, 2, [k], new Map(), new Set([k]), new Set([k])); expect(book.get(k)).toMatchObject({ n: null, unit: -9 }); learn(book, 3, [k], new Map(), new Set(), new Set([k])); expect(book.get(k)).toMatchObject({ n: null, unit: null });
});
