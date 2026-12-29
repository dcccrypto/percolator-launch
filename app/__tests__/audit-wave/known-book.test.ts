/** The rule of lib/engine/addons/views/known-names.ts by itself: what is known of one market after answers in any order. On the page and in the file: known-names.test.tsx */
import { expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";

const h = vi.hoisted(() => ({ say: (_split: Set<string>, _unsure: Set<string>): Map<string, unknown> | Promise<Map<string, unknown>> => new Map<string, unknown>() }));
vi.mock("@/lib/engine/addons/views/market-names", async (o) => ({ ...(await o<object>()), namesOf: async (_c: unknown, _m: unknown, unsure: Set<string>, split: Set<string>) => h.say(split, unsure) }));
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { askNames, drawn, forgetNames, known, learn, unitOf, type Known } from "@/lib/engine/addons/views/known-names";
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
      if (before?.n && before.by === 3 && now!.n !== before.n) expect(["name", "no name", "contradiction"]).toContain(what);
    }
  }
});
const MINT = "MINT", item = (address: PublicKey, asset: string | null, o: Partial<MarketItem> = {}) => ({ address, asset, official: false, label: asset ?? "Market 7xKq…1a", unitExp: null, ...(asset ? { mint: asset } : {}), ...o }) as unknown as MarketItem;
it("3,000 sequences of answers and of lists of markets, each with its own time, heard and drawn in any order: the latest word counts, and a unit that nobody read is never known", async () => {
  const at = Keypair.generate().publicKey, k = at.toBase58(), met = new Set<string>();
  for (let s = 0; s < 3_000; s++) {
    const R = rng(SEED * 300_000 + s), t0 = 1_000_000 * (s + 1), said: { by: number; n: string | null; at: number }[] = [], log: string[] = [], read = new Set<number>(); forgetNames(); let knew = false;
    const kinds = R.chance(0.5) ? (["answer", "contradiction", "list", "list without a name", "guess"] as const) : (["old copy", "old copy", "nowhere", "list", "list without a name"] as const), events = [1, 2, 3, 4, 5, 6, 7].map((i) => { // every question is asked at its time, in order; its answer comes when it comes
      const t = t0 + i * 1_000, what = R.pick(kinds), n = R.pick(["RAY", "WIF"]), unit = R.pick([-9, -12, null]); let come = () => {}, out: Promise<void> | null = null;
      if (["answer", "contradiction", "old copy", "nowhere"].includes(what)) { const now = vi.spyOn(Date, "now").mockReturnValue(t), gate = new Promise<void>((y) => { come = y; }); h.say = async (split, unsure) => { await gate; if (what === "old copy") unsure.add(k); return what === "nowhere" ? new Map() : what === "contradiction" ? (split.add(k), new Map()) : new Map([[k, { name: n, mint: MINT, unitExp: unit ?? -9 }]]); }; out = askNames({} as never, [k]); now.mockRestore(); }
      return { i, t, what, n, unit, come, out };
    });
    for (const { i, t, what, n, unit, come, out } of events.sort(() => (R.chance(0.3) ? 1 : -1))) {
      const before = unitOf(k); log.push(`${i} ${what} ${n} ${unit}`);
      if (out) { come(); await out; said.push({ by: what === "nowhere" ? 1 : what === "old copy" ? 2 : 3, n: what === "answer" || what === "old copy" ? n : null, at: t }); if (what === "answer" || what === "old copy") read.add(unit ?? -9);
      } else if (what === "list") { drawn(item(at, n, { mint: MINT, unitExp: unit, readAt: t }), []); said.push({ by: 3, n, at: t }); if (unit !== null) read.add(unit); }
      else drawn(item(at, null, what === "guess" ? { unitExp: -6, unitGuess: true, readAt: t } : { unitExp: unit, readAt: t })); if (what === "list without a name" && unit !== null) read.add(unit);
      const last = [...said].sort((a, b) => b.by - a.by || b.at - a.at)[0], tell = `seed ${SEED} sequence ${s}: ${log.join("; ")}`; expect(known(k)?.n?.name ?? null, tell).toBe(last?.n ?? null); expect(known(k)?.by ?? 0, tell).toBe(last?.by ?? 0);
      const u = unitOf(k) ?? null; if (u !== null) { expect([...read], tell).toContain(u); knew = true; } if (what === "guess" || (what.startsWith("list") && before != null && last && last.by === 3 && last.at > t)) expect(u, tell).toBe(before ?? null); // an earlier list changes nothing that is known
       if (before != null && u === null) expect(what, tell).toBe("contradiction"); // only that takes away how it counts
      met.add(`${what} ${last && last.at > t ? "late" : "in time"}`);
    }
    if (log.some((x) => / list( without a name)? \w+ -/.test(x))) expect(knew, `seed ${SEED} sequence ${s}: ${log.join("; ")}`).toBe(true); // what a list read is known, whenever it is drawn
  }
  expect(met.size).toBeGreaterThanOrEqual(10);
});
it("two questions in one millisecond, or with the device's clock set back between them: the later one counts", async () => {
  const at = Keypair.generate().publicKey, k = at.toBase58(), t = Date.now(), ask = async (name: string, now: number) => { const c = vi.spyOn(Date, "now").mockReturnValue(now); h.say = () => new Map([[k, { name, mint: name, unitExp: -6 }]]); await askNames({} as never, [k]); c.mockRestore(); return known(k)!.n!.name; }; forgetNames();
  expect([await ask("A", t), await ask("B", t), await ask("C", t - 3_600_000)]).toEqual(["A", "B", "C"]);
});
it("J1: a list that lacks the market's price relay guesses how it counts: the guess is not remembered, and what was read stays", () => {
  const at = Keypair.generate().publicKey, k = at.toBase58(), guess = item(at, null, { unitExp: -6, unitGuess: true, readAt: 9 }); forgetNames(); drawn(guess); expect(unitOf(k)).toBeNull(); expect(known(k)).toBeUndefined();
  drawn(item(at, null, { unitExp: -12, readAt: 1 })); drawn(guess); expect(unitOf(k)).toBe(-12); forgetNames(); drawn(item(at, "BONK", { unitExp: -12, readAt: 1 }), []); drawn(guess); expect(known(k)!.n).toMatchObject({ name: "BONK", unitExp: -12 });
});
it("J2: a list that was read before an answer was asked for does not take its place, however late it is drawn; one that was read after it does", async () => {
  const at = Keypair.generate().publicKey, k = at.toBase58(); forgetNames(); h.say = () => new Map([[k, { name: "NEW", mint: "NEW", unitExp: -9 }]]); const t = Date.now(); await askNames({} as never, [k]);
  drawn(item(at, "OLD", { unitExp: -6, readAt: t - 60_000 }), []); expect(known(k)!.n).toMatchObject({ name: "NEW", unitExp: -9 }); drawn(item(at, "OLD", { unitExp: -6 }), []); expect(known(k)!.n!.name).toBe("NEW"); // no time: as old as can be
  drawn(item(at, "LATER", { unitExp: -6, readAt: t + 60_000 }), []); expect(known(k)!.n).toMatchObject({ name: "LATER", unitExp: -6 });
});
it("a list of before an answer fills in how the market counts where that answer did not know it, but never for another token", async () => {
  const at = Keypair.generate().publicKey, k = at.toBase58(), t = Date.now(), says = async (n: KnownName | null) => { forgetNames(); h.say = (split) => (n ? new Map([[k, n]]) : (split.add(k), new Map())); await askNames({} as never, [k]); drawn(item(at, "WIF", { unitExp: -9, readAt: t - 60_000 }), []); return unitOf(k); };
  expect(await says(null)).toBe(-9); expect(await says({ name: "WIF", mint: "WIF", unitExp: null })).toBe(-9); expect(await says({ name: "RAY", mint: "RAY", unitExp: null })).toBeNull();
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
