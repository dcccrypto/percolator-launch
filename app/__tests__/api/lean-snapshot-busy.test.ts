// @vitest-environment node
/** GET /api/lean/snapshot when the RPC is busy or silent: every request is answered in time, with the last good file while a page still accepts it */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const s = vi.hoisted(() => ({ build: null as null | ((a: { page: string | null; deadline: number; base: { at: number } | null }) => Promise<unknown>) }));
vi.mock("@/lib/engine/snapshot-build", () => ({ buildSnapshot: (a: { page: string | null; deadline: number; base: { at: number } | null }) => s.build!(a) }));
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true, leanDeploymentInline: () => "{}", leanDeploymentUrl: () => undefined }));

let GET: typeof import("@/app/api/lean/snapshot/route").GET;
const ask = async (page = "") => { const t0 = Date.now(), r = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/snapshot${page && `?page=${page}`}`)); return { status: r.status, cache: r.headers.get("cache-control"), at: ((await r.json()) as { at?: number }).at, ms: Date.now() - t0 }; };
const run = async <T,>(p: Promise<T>, ms = 60_000): Promise<T> => { await vi.advanceTimersByTimeAsync(ms); return p; };
beforeEach(async () => { vi.useFakeTimers(); vi.resetModules(); ({ GET } = await import("@/app/api/lean/snapshot/route")); });
afterEach(() => { vi.useRealTimers(); });

it("both pages asked at once from an RPC that does not answer: each request ends within 8 s with 503, never cached", async () => {
  s.build = () => new Promise(() => {});
  const all = await run(Promise.all([ask(), ask("create")]));
  for (const r of all) { expect(r).toMatchObject({ status: 503, cache: "no-store" }); expect(r.ms).toBeLessThanOrEqual(8_000); }
});
it("a failed build is not started over within the request", async () => {
  let n = 0; s.build = async () => { n++; throw new Error("429"); };
  expect((await run(ask())).status).toBe(503);
  expect(n).toBe(1);
});
it("a failed build serves the last good file, for a short time only, and not once its reads are 40 s old", async () => {
  s.build = async () => ({ v: 1, at: Date.now(), entries: {} });
  const good = await run(ask(), 1);
  expect(good.cache).toMatch(/stale-if-error/);
  s.build = async () => { throw new Error("429"); };
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await run(ask(), 1)).toMatchObject({ status: 200, at: good.at, cache: "public, s-maxage=5" });
  await vi.advanceTimersByTimeAsync(20_000);
  expect((await run(ask(), 1)).status).toBe(503);
});
it("a file with holes never replaces a complete one that is still fresh enough, and is kept for a short time only", async () => {
  const build = (partial: boolean) => async () => ({ v: 1, at: Date.now(), entries: {}, ...(partial ? { partial: true } : {}) });
  s.build = build(true);
  expect((await run(ask(), 1)).cache).toBe("public, s-maxage=5"); // nothing better yet
  await vi.advanceTimersByTimeAsync(5_000);
  s.build = build(false);
  const whole = await run(ask(), 1);
  expect(whole.cache).toMatch(/s-maxage=10/);
  s.build = build(true);
  for (const wait of [15_000, 15_000]) { await vi.advanceTimersByTimeAsync(wait); expect(await run(ask(), 1)).toMatchObject({ at: whole.at, cache: "public, s-maxage=5" }); }
  await vi.advanceTimersByTimeAsync(15_000);
  expect((await run(ask(), 1)).at).toBeGreaterThan(whole.at!);
});
it("the wait for a busy RPC counts from the request, also for a build that had to queue", async () => {
  const t0 = Date.now(), deadlines: number[] = [];
  s.build = async (a) => { deadlines.push(a.deadline - t0); await new Promise((r) => setTimeout(r, 2_000)); return { v: 1, at: Date.now(), entries: {} }; };
  await run(Promise.all([ask(), ask("create")]));
  expect(deadlines).toEqual([5_000, 5_000]);
});
it("a complete file lends its answers to the next page's build for 10 s; one with holes never does", async () => {
  const bases: (number | null)[] = [];
  const build = (partial: boolean) => async (a: { base: { at: number } | null }) => { bases.push(a.base?.at ?? null); return { v: 1, at: a.base?.at ?? Date.now(), entries: {}, ...(partial ? { partial: true } : {}) }; };
  s.build = build(true); await run(ask(), 1);
  s.build = build(false); const first = await run(ask("create"), 1);
  await vi.advanceTimersByTimeAsync(3_000); await run(ask(), 1); // the list's own answer with holes is 3 s old: built again, on the complete file
  await vi.advanceTimersByTimeAsync(10_000); await run(ask(), 1);
  expect(bases).toEqual([null, null, first.at, null]);
});
it("a build that hangs holds the next page up for 10 s, not for good", async () => {
  s.build = (a) => (a.page === null ? new Promise(() => {}) : Promise.resolve({ v: 1, at: Date.now(), entries: {} }));
  const [list, create] = await run(Promise.all([ask(), ask("create")]));
  expect([list.status, create.status]).toEqual([503, 503]);
  expect((await run(ask("create"), 1)).status).toBe(200);
});
