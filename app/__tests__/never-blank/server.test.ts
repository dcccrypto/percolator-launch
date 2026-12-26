// @vitest-environment node
/** The server's side of "never an empty list": the last good list outlives the instance and the outage, and the list file does not use up a visitor's calls */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const s = vi.hoisted(() => ({ build: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/engine/snapshot-build", () => ({ buildSnapshot: () => s.build!() }));
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true, leanDeploymentInline: () => "{}", leanDeploymentUrl: () => undefined }));

const SYMBOL = Symbol.for("@vercel/request-context");
let dir = "";
const file = () => ({ v: 1, at: Date.now(), entries: {}, heads: { m1: { n: "Fartcoin", p: "1.00" } }, first: "m1" });
const good = () => { s.build = async () => file(); };
const bad = () => { s.build = async () => { throw new Error("429"); }; };
/** a new instance of the function: nothing in memory */
const instance = async () => { vi.resetModules(); return (await import("@/app/api/lean/snapshot/route")).GET; };
type Route = Awaited<ReturnType<typeof instance>>;
const ask = async (GET: Route) => { const r = await GET(new NextRequest("https://devnet.percolator.trade/api/lean/snapshot")); return { status: r.status, kept: r.headers.get("x-lean-kept"), body: (await r.json()) as { at?: number; heads?: Record<string, unknown> } }; };
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const written = () => new Promise((r) => setTimeout(r, 100)); // the copy is written beside the answer

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "never-blank-"));
  process.env.LEAN_KEPT_DIR = dir;
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as Record<symbol, unknown>)[SYMBOL];
  delete process.env.LEAN_KEPT_DIR;
  rmSync(dir, { recursive: true, force: true });
});

describe("the list file when no new one can be built", () => {
  it("a new instance serves the list another one kept, for hours; 503 only when there is none", async () => {
    good();
    const first = await ask(await instance());
    await written();
    bad();
    later(2 * 3_600_000);
    const other = await instance();
    const kept = await ask(other);
    expect(kept).toMatchObject({ status: 200, kept: "file" });
    expect(kept.body.at).toBe(first.body.at); // said with its real age: a page only looks at it
    expect(Object.keys(kept.body.heads ?? {})).toEqual(["m1"]);
    later(5 * 3_600_000);
    expect((await ask(await instance())).status).toBe(503);
  });

  it("the same instance goes on with its own list after the page would no longer take numbers from it", async () => {
    good();
    const GET = await instance();
    const first = await ask(GET);
    bad();
    later(10 * 60_000);
    const old = await ask(GET);
    expect(old.status).toBe(200);
    expect(old.body.at).toBe(first.body.at);
  });

  it("on Vercel the copy is in the Runtime Cache of the request", async () => {
    const store = new Map<string, unknown>();
    (globalThis as Record<symbol, unknown>)[SYMBOL] = { get: () => ({ cache: { get: async (k: string) => store.get(k), set: async (k: string, v: unknown) => { store.set(k, v); } } }) };
    good();
    await ask(await instance());
    await written();
    expect(store.size).toBe(1);
    bad();
    later(3_600_000);
    expect(await ask(await instance())).toMatchObject({ status: 200, kept: "runtime-cache" });
  });
});

describe("one address with many visitors behind it", () => {
  it("30 visitors loading the pages' public reads again and again are not refused, and their other calls are still counted apart", async () => {
    vi.useRealTimers();
    vi.stubEnv("TRUSTED_PROXY_DEPTH", "1");
    vi.resetModules();
    const { middleware } = await import("@/middleware");
    const call = (path: string, method = "GET") => middleware(new NextRequest(`http://localhost:3000${path}`, { method, headers: { host: "localhost:3000", "x-forwarded-for": "203.0.113.9" } }));
    const statuses: number[] = [];
    for (let visit = 0; visit < 30; visit++) {
      for (let again = 0; again < 10; again++) statuses.push((await call("/api/lean/snapshot")).status);
      for (const path of ["/api/incident", "/api/live-config", "/api/lean/index-stats", "/api/lean/feeds", "/api/lean/qualifying", "/api/chart/So11111111111111111111111111111111111111112"]) for (let again = 0; again < 4; again++) statuses.push((await call(path)).status);
    }
    expect(statuses.filter((x) => x === 429)).toEqual([]);
    // a caller's own calls keep their own count: none of the above used it up, and it still ends
    const own: number[] = [];
    for (let i = 0; i < 121; i++) own.push((await call("/api/lean/feeds", "POST")).status);
    expect(own.slice(0, 120).filter((x) => x === 429)).toEqual([]);
    expect(own[120]).toBe(429);
    expect((await call(`/api/lean/feeds?mint=So11111111111111111111111111111111111111112`)).status).toBe(429);
    vi.unstubAllEnvs();
  });
});
