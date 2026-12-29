/** The rule of lib/engine/addons/views/known-names.ts by itself: what is known of one market after answers in any order. On the page and in the file: known-names.test.tsx */
import { expect, it } from "vitest";
import { learn, type Known } from "@/lib/engine/addons/views/known-names";
import type { KnownName } from "@/lib/engine/addons/views/market-names";

const SEED = Number(process.env.SEED ?? 1);
const rng = (seed: number) => { let a = (seed * 0x9e3779b1) >>> 0; const f = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; return { int: (n: number) => Math.floor(f() * n), chance: (p: number) => f() < p, pick: <T,>(l: readonly T[]): T => l[Math.floor(f() * l.length)]! }; };

it("20,000 sequences of answers, in any order: what stands there follows from all that was said, not from the order it came in", () => {
  const N = (name: string, unitExp: number | null = -6): KnownName => ({ name, mint: null, unitExp });
  for (let s = 0; s < 20_000; s++) {
    const R = rng(SEED * 100_000 + s), book: Known = new Map(), k = "m", said: { what: string; n: KnownName | null; ask: number }[] = [];
    for (const ask of Array.from({ length: 6 }, (_, i) => i + 1).sort(() => (R.chance(0.3) ? 1 : -1))) {
      const what = R.pick(["name", "name", "no name", "contradiction", "nowhere", "short", "old copy"] as const), n = what === "name" || what === "old copy" ? N(R.pick(["RAY", "WIF"])) : what === "no name" ? N("Older market", -9) : null, before = book.get(k);
      learn(book, ask, [k], new Map(n ? [[k, n]] : []), new Set(what === "short" || what === "old copy" ? [k] : []), new Set(what === "contradiction" ? [k] : [])); if (what !== "short") said.push({ what, n, ask });
      const read = said.filter((x) => ["name", "no name", "contradiction"].includes(x.what)).sort((a, b) => b.ask - a.ask)[0], old = said.find((x) => x.what === "old copy"), want = read ? read.n : old ? old.n : said.length ? null : undefined, now = book.get(k);
      expect(now?.n, `sequence ${s}: ${said.map((x) => `${x.ask} ${x.what}`).join()}`).toBe(want);
      // what stood there goes only when an answer that had read the market says so
      if (before && now!.n !== before.n && before.n) expect(["name", "no name", "contradiction"]).toContain(what);
    }
  }
});
