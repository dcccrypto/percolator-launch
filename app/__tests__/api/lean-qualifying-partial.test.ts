// @vitest-environment node
/** launch#4242, found and written by 0x-SquidSol: GET /api/lean/qualifying while each look can check only some of the tokens. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const s = vi.hoisted(() => ({ look: null as null | ((...a: unknown[]) => Promise<unknown>), devnet: true }));
vi.mock("@/lib/feeds/tokens", () => ({ QUALIFY_KEPT: 12, qualifyingTokens: (...a: unknown[]) => s.look!(...a) }));
vi.mock("@/lib/feeds/registrar", () => ({ NOT_HERE: "no", readIds: () => ({}), readAdmin: () => ({}) }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => ({}) }));
vi.mock("@/app/api/lean/faucet/core", () => ({ clusterAllowsFaucet: () => true, isDevnet: async () => s.devnet }));
let GET: () => Promise<Response>;
beforeEach(async () => { s.devnet = true; vi.useFakeTimers(); vi.resetModules(); vi.spyOn(console, "error").mockImplementation(() => {}); GET = (await import("@/app/api/lean/qualifying/route")).GET as never; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const row = (mint: string, priceUsd: number) => ({ mint, priceUsd }), ask = async () => { const r = await GET(), b = await r.json(); return b.results ? b.results.map((x: { mint: string; priceUsd: number }) => `${x.mint} ${x.priceUsd}`).join(", ") : `${r.status}`; };
const part = (rows: object[], unchecked: string[]) => (unchecked.length ? Object.defineProperties(rows, { partial: { value: true }, unchecked: { value: unchecked } }) : rows);
/** A, B and C pass at a price of 1. From then on A costs 0.2 and B does not pass any more. C: `c` */
async function day(c: "refused" | "unchecked" | "all fails") {
  s.look = async () => [row("A", 1), row("B", 1), row("C", 1)]; const out = [`at first: ${await ask()}`];
  s.look = async () => { if (c === "all fails") throw new Error("away"); return part([row("A", 0.2)], c === "unchecked" ? ["C"] : []); };
  for (const min of [11, 30, 60, 720]) { for (let i = 0; i < min; i++) { await vi.advanceTimersByTimeAsync(60_000); if (i % 5 === 4 || i === min - 1) await ask(); } out.push(`${min} min on: ${await ask()}`); }
  console.log(`${c}: ${out.join(" | ")}`); return out;
}
it("control: later looks check everything", async () => { const l = await day("refused"); expect(l[1]).toBe("11 min on: A 0.2"); expect(l[4]).toBe("720 min on: A 0.2"); });
it("later looks cannot check one token: what they say of the others counts, and that one goes after an hour", async () => {
  const l = await day("unchecked"); expect(l[1]).toBe("11 min on: A 0.2, C 1"); expect(l[2]).toBe("30 min on: A 0.2, C 1"); expect(l[4]).toBe("720 min on: A 0.2");
});
it("later looks fail as a whole: the list goes after an hour", async () => { const l = await day("all fails"); expect(l[2]).toBe("30 min on: A 1, B 1, C 1"); expect(l[4]).toBe("720 min on: 503"); });
it("a look that could not check every token is tried again after a minute, a whole one after ten; never more than 12 rows", async () => {
  let looks = 0; const twelve = (px: number) => Array.from({ length: 12 }, (_, i) => row(`T${i}`, px)); s.look = async () => { looks++; return [row("C", 1)]; }; await ask();
  s.look = async () => { looks++; return part(twelve(2), ["C"]); }; await vi.advanceTimersByTimeAsync(5 * 60_000); await ask(); expect(looks).toBe(1);
  await vi.advanceTimersByTimeAsync(6 * 60_000); expect((await ask()).split(", ")).toEqual(twelve(2).map((x) => `${x.mint} 2`)); expect(looks).toBe(2);
  await vi.advanceTimersByTimeAsync(61_000); await ask(); expect(looks).toBe(3);
});
/** the look says through its sixth argument that it went on past the first tokens */
const far = (a: unknown[]) => (a[5] as (() => void) | undefined)?.();
it("a look that went past the first tokens is not made again for ten minutes, also when some stay unchecked", async () => {
  let looks = 0; s.look = async (...a) => { looks++; far(a); return part([row("A", 1)], ["C"]); };
  await ask(); for (let i = 0; i < 9; i++) { await vi.advanceTimersByTimeAsync(61_000); await ask(); } expect(looks).toBe(1);
  await vi.advanceTimersByTimeAsync(61_000 * 2); await ask(); expect(looks).toBe(2);
});
it("a list that is empty because tokens were not checked is looked for again after six minutes, also after such a look", async () => {
  let looks = 0; s.look = async (...a) => { looks++; far(a); return part([], ["C"]); };
  await ask(); await vi.advanceTimersByTimeAsync(5 * 60_000); await ask(); expect(looks).toBe(1); // not before the six minutes are over
  s.look = async (...a) => { looks++; far(a); return [row("C", 2)]; }; await vi.advanceTimersByTimeAsync(61_000); expect(await ask()).toBe("C 2"); expect(looks).toBe(2);
});
it("a first look that fails after going far is made again after six minutes", async () => {
  let looks = 0; s.look = async (...a) => { looks++; far(a); throw new Error("away"); };
  expect(await ask()).toBe("503"); s.look = async () => { looks++; return [row("C", 2)]; };
  await vi.advanceTimersByTimeAsync(5 * 60_000); expect(await ask()).toBe("503"); expect(looks).toBe(1);
  await vi.advanceTimersByTimeAsync(61_000); expect(await ask()).toBe("C 2"); expect(looks).toBe(2);
});
it("a whole look that finds nothing keeps the ten minutes after going far", async () => {
  let looks = 0; s.look = async (...a) => { looks++; far(a); return []; };
  await ask(); for (let i = 0; i < 9; i++) { await vi.advanceTimersByTimeAsync(61_000); await ask(); } expect(looks).toBe(1);
});
it.each([["fails", async () => { throw new Error("away"); }], ["checks nothing", async () => part([], ["C"])], ["finds nothing", async () => []]] as const)("an empty list, while each look %s, is looked for ten times an hour at most", async (_how, answer) => {
  let looks = 0; s.look = async () => { looks++; return answer(); };
  for (let i = 0; i < 3_600; i++) { await ask(); await vi.advanceTimersByTimeAsync(1_000); }
  expect(looks).toBeGreaterThan(5); expect(looks).toBeLessThanOrEqual(10);
});
it("an answer says when not every token was checked", async () => {
  const said = async () => (await (await GET()).json()) as { results: unknown[]; unchecked?: boolean };
  s.look = async () => part([], ["C"]); expect(await said()).toEqual({ results: [], unchecked: true });
  s.look = async () => []; await vi.advanceTimersByTimeAsync(11 * 60_000); expect(await said()).toEqual({ results: [] });
});
it("a row that the last look did not check says when it was checked; a checked one says nothing", async () => {
  vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
  s.look = async () => [row("A", 1), row("C", 1)]; await ask();
  s.look = async () => part([row("A", 2)], ["C"]); await vi.advanceTimersByTimeAsync(11 * 60_000);
  const got = ((await (await GET()).json()) as { results: { mint: string; priceAt?: number }[] }).results;
  expect(got.map((x) => [x.mint, x.priceAt])).toEqual([["A", undefined], ["C", Date.parse("2027-01-01T12:00:00Z")]]);
});
it("the first rows written before the page is there carry no price of an earlier look", async () => {
  const full = (mint: string) => ({ ...row(mint, 1), symbol: mint, change24h: 3, liquidityUsd: 5, check: { status: "ok", flags: [] } });
  s.look = async () => [full("A"), full("C")]; await ask();
  s.look = async () => part([full("A")], ["C"]); await vi.advanceTimersByTimeAsync(11 * 60_000);
  const early = ((await (await GET()).json()) as { early?: { m: string; p: string; c: string }[] }).early;
  expect(early).toBeUndefined(); // no feed list here, so no row is known to have no market
  const { earlyTokens } = await import("@/lib/feeds/early");
  expect(earlyTokens([full("A"), { ...full("C"), priceAt: 1 }]).map((x) => [x.m, x.p, x.c])).toEqual([["A", "$1.0000", "+3.00%"], ["C", "", ""]]);
});
it.each([["fails as a whole", () => { s.look = async () => { throw new Error("away"); }; }], ["is not made, the network not answering", () => { s.devnet = false; }]] as const)("a list whose next look %s says with every row when it was checked", async (_, then) => {
  vi.setSystemTime(new Date("2027-01-01T12:00:00Z"));
  const at = async () => ((await (await GET()).json()) as { results: { mint: string; priceAt?: number }[] }).results.map((x) => [x.mint, x.priceAt]);
  s.look = async () => [row("A", 1), row("C", 1)]; expect(await at()).toEqual([["A", undefined], ["C", undefined]]);
  then(); await vi.advanceTimersByTimeAsync(12 * 60_000);
  const first = Date.parse("2027-01-01T12:00:00Z"); expect(await at()).toEqual([["A", first], ["C", first]]);
});
