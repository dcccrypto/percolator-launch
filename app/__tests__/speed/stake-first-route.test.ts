// @vitest-environment node
/** GET /api/lean/snapshot?funds=1: the funds for /stake's first picture. One build serves many askers; a node that fails or says nothing gives an answer that is not kept, and the next one tries again */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { etagOf } from "@/lib/etag";

const s = vi.hoisted(() => ({ funds: null as null | (() => Promise<unknown>), asked: [] as { base?: { at: number } | null }[] }));
vi.mock("@/lib/engine/stake-first", () => ({ buildFunds: (a: { base?: { at: number } | null }) => { s.asked.push(a); return s.funds!(); } }));
vi.mock("@/lib/engine/snapshot-build", () => ({ buildSnapshot: async () => ({ v: 1, at: Date.now(), entries: {} }) }));
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true, leanDeploymentInline: () => "{}", leanDeploymentUrl: () => undefined }));

const file = () => ({ v: 1, at: Date.now(), funds: [{ k: "m1", n: "SOL", m: "$1.00", s: "30%" }], away: 0 });
const instance = async () => { vi.resetModules(); return (await import("@/app/api/lean/snapshot/route")).GET; };
const ask = async (GET: Awaited<ReturnType<typeof instance>>, q = "?funds=1") => { const r = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/snapshot${q}`)); return { status: r.status, cache: r.headers.get("cache-control"), tag: r.headers.get("etag"), body: (await r.json()) as Record<string, unknown> }; };
let dir = "";
beforeEach(() => { process.env.LEAN_KEPT_DIR = dir = mkdtempSync(join(tmpdir(), "stake-first-")); vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }); s.asked = []; s.funds = async () => file(); });
afterEach(() => { vi.useRealTimers(); delete process.env.LEAN_KEPT_DIR; rmSync(dir, { recursive: true, force: true }); });

it("the funds, built on the market list of a moment ago, kept by the CDN for 10 s and stale for 10 more", async () => {
  const r = await ask(await instance());
  expect(r).toMatchObject({ status: 200, body: { funds: [{ k: "m1" }] } }); expect(r.cache).toBe("public, s-maxage=10, stale-while-revalidate=10");
  expect(s.asked[0]!.base).toMatchObject({ at: Date.now() });
  expect(r.tag).toBe(etagOf(r.body)); // without a validator WebKit does not keep it for the <head> script
});
it("asked a thousand times, also all at once and with other words in the address: one build in 10 s", async () => {
  const GET = await instance();
  await Promise.all(Array.from({ length: 500 }, (_, i) => ask(GET, `?funds=1&x=${i}`)));
  for (let i = 0; i < 500; i++) await ask(GET);
  expect(s.asked).toHaveLength(1);
  vi.setSystemTime(Date.now() + 10_000); await ask(GET); expect(s.asked).toHaveLength(2);
});
it("a read that fails: an answer nobody keeps, and the next asker gets a new try", async () => {
  const GET = await instance();
  s.funds = async () => { throw new Error("429"); };
  expect(await ask(GET)).toMatchObject({ status: 503, cache: "no-store", tag: null });
  s.funds = async () => file(); expect((await ask(GET)).status).toBe(200);
});
it("a node that never answers: refused after 7 s, and it does not hold the next build back", async () => {
  const GET = await instance();
  s.funds = () => new Promise(() => {});
  const first = ask(GET); await vi.advanceTimersByTimeAsync(7_000);
  expect(await first).toMatchObject({ status: 503, cache: "no-store" });
  s.funds = async () => file(); expect((await ask(GET)).status).toBe(200);
});
it("the other answers of this address carry no funds", async () => {
  const GET = await instance(); await ask(GET);
  for (const q of ["", "?rows=1", "?head=m1"]) expect(JSON.stringify((await ask(GET, q)).body)).not.toContain("funds");
  expect(s.asked).toHaveLength(1);
});
