// @vitest-environment node
/** GET /api/lean/snapshot?bars=<market>, from the list's file and the chart's own history; and the age that history says of itself */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";

const s = vi.hoisted(() => ({ build: null as null | (() => Promise<unknown>), builds: 0 }));
vi.mock("@/lib/engine/snapshot-build", () => ({ buildSnapshot: () => { s.builds++; return s.build!(); } }));
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true, leanDeploymentInline: () => "{}", leanDeploymentUrl: () => undefined }));

const HIST = "/api/chart/MINT?timeframe=minute&aggregate=15&limit=1000", candle = { timestamp: 900_000, open: 1, high: 2, low: 1, close: 2, volume: 1 };
const file = () => ({ v: 1, at: Date.now(), entries: {}, heads: { m1: { n: "WIF", p: "2.00" } }, first: "m1", hist: { m1: [HIST, 2], m2: ["/api/lean/candles/BTC?timeframe=minute&aggregate=15", 50_000] } });
const instance = async () => { vi.resetModules(); return (await import("@/app/api/lean/snapshot/route")).GET; };
const ask = async (GET: Awaited<ReturnType<typeof instance>>, q: string, host = "devnet.percolator.trade") => { const r = await GET(new NextRequest(`https://${host}/api/lean/snapshot${q}`)); return { status: r.status, cache: r.headers.get("cache-control"), body: (await r.json()) as Record<string, unknown> }; };
let chart: ReturnType<typeof vi.fn>, dir = ""; // the list another instance kept lies in a folder: one for each row
beforeEach(() => { process.env.LEAN_KEPT_DIR = dir = mkdtempSync(join(tmpdir(), "first-bars-")); vi.useFakeTimers({ toFake: ["Date"] }); s.builds = 0; s.build = async () => file(); chart = vi.fn(async () => ({ ok: true, json: async () => ({ at: Date.now() - 40_000, candles: [candle] }) })); vi.stubGlobal("fetch", chart); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.LEAN_KEPT_DIR; rmSync(dir, { recursive: true, force: true }); });

it("the bars of a market, read from this site's own chart history, with that history's age; one market list serves many", async () => {
  const GET = await instance(), r = await ask(GET, "?bars=m1");
  expect(chart.mock.calls.map((c) => c[0])).toEqual([`https://devnet.percolator.trade${HIST}`]); expect(r).toMatchObject({ status: 200, body: { v: 1, k: "m1", kind: "dex", at: Date.now() - 40_000, pic: { n: 1 } } }); expect(r.cache).toMatch(/^public, s-maxage=20/);
  vi.setSystemTime(Date.now() + 60_000); await ask(GET, "?bars=m1"); expect(s.builds).toBe(1);
});
it("without a market: the one /trade opens on", async () => { expect((await ask(await instance(), "?bars=")).body).toMatchObject({ k: "m1", kind: "dex" }); });
it.each(["nonsense", "constructor", "__proto__", "%3Cscript%3E"])("%s is no market: no bars, no read, and not said back", async (q) => { expect((await ask(await instance(), `?bars=${q}`)).body).toEqual({ v: 1, at: Date.now() }); expect(chart).not.toHaveBeenCalled(); });
it("a name the site does not own is never asked", async () => { const r = await ask(await instance(), "?bars=m1", "evil.test"); expect(r.body.pic).toBeUndefined(); expect(chart).not.toHaveBeenCalled(); });
it("no list, or a history that refuses, answers half or nonsense: an empty answer that is kept for a short time only", async () => {
  s.build = async () => { throw new Error("429"); }; expect((await ask(await instance(), "?bars=m1")).body.pic).toBeUndefined(); s.build = async () => file();
  for (const bad of [async () => ({ ok: false, json: async () => ({}) }), async () => { throw new Error("down"); }, async () => ({ ok: true, json: async () => ({ candles: [candle] }) }), async () => ({ ok: true, json: async () => null })]) { chart.mockImplementation(bad); const r = await ask(await instance(), "?bars=m1"); expect([r.status, r.body.pic, r.cache]).toEqual([200, undefined, "public, s-maxage=10"]); }
});
it("where the bars come from is in no public file", async () => { const GET = await instance(); for (const q of ["", "?rows=1", "?head=m1"]) expect(JSON.stringify((await ask(GET, q)).body)).not.toMatch(/hist|MINT/); });

it("/api/chart says when its candles were read: the time of the read, also when it answers from memory", async () => {
  const mint = Keypair.generate().publicKey.toBase58(), { GET } = await import("@/app/api/chart/[mint]/route"), get = async () => (await (await GET(new NextRequest(`http://x/api/chart/${mint}?timeframe=minute&aggregate=15&limit=5`), { params: Promise.resolve({ mint }) })).json()) as { at?: number; candles: unknown[]; cached: boolean };
  let up = true; vi.stubGlobal("fetch", vi.fn(async (u: string) => (!up ? { ok: false, status: 429, json: async () => ({}) } : { ok: true, status: 200, json: async () => (u.includes("top_pools") ? { data: { relationships: { top_pools: { data: [{ id: "solana_P" }] } } } } : { data: { attributes: { ohlcv_list: [[900, 1, 2, 1, 2, 3]] } } }) })));
  const t = Date.now(); expect(await get()).toMatchObject({ at: t, cached: false }); vi.setSystemTime(t + 30_000); expect(await get()).toMatchObject({ at: t, cached: true });
  up = false; vi.setSystemTime(t + 300_000); expect(await get()).toMatchObject({ at: t, cached: true }); // the source refuses: the last good ones, as old as they are
  vi.setSystemTime(t + 3_600_000); const none = await get(); expect(none.candles).toEqual([]); expect(none.at).toBeUndefined();
});

it.each([["in one process", false], ["as two functions with a memory each", true]])("one caller has one allowance of outside reads over both routes, run %s; another caller is not held up, and what is in memory is free", async (_, apart) => {
  vi.resetModules(); const GET = (await import("@/app/api/lean/snapshot/route")).GET; if (apart) vi.resetModules(); const CHART = (await import("@/app/api/chart/[mint]/route")).GET, mints = Array.from({ length: 60 }, () => Keypair.generate().publicKey.toBase58());
  s.build = async () => ({ ...file(), hist: Object.fromEntries(mints.map((m) => [m, [`/api/chart/${m}?timeframe=minute&aggregate=15&limit=1000`, 2]])) });
  const source = vi.fn(async (u: string) => (u.includes("top_pools") ? { data: { relationships: { top_pools: { data: [{ id: `solana_${/tokens\/(\w+)/.exec(u)?.[1] ?? "P"}` }] } } } } : { data: { attributes: { ohlcv_list: [[900, 1, 2, 1, 2, 3]] } } })), reads = () => source.mock.calls.filter((c) => c[0].includes("ohlcv")).length, looked = () => source.mock.calls.filter((c) => c[0].includes("top_pools")).length;
  const from = (who: string) => ({ headers: { "x-forwarded-for": who, "x-real-ip": who } }), chartOf = (m: string, who: string, page = "") => CHART(new NextRequest(`https://devnet.percolator.trade/api/chart/${m}?timeframe=minute&aggregate=15&limit=1000${page}`, from(who)), { params: Promise.resolve({ mint: m }) });
  vi.stubGlobal("fetch", vi.fn(async (u: string) => (u.startsWith("https://devnet.percolator.trade/api/chart/") ? chartOf(/chart\/(\w+)/.exec(u)![1]!, "10.0.0.1") : { ok: true, status: 200, json: async () => source(u) })));
  const bars = async (m: string, who: string) => !!((await (await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/snapshot?bars=${m}`, from(who)))).json()) as { pic?: unknown }).pic;
  for (const m of mints) await bars(m, "1.1.1.1"); expect(reads()).toBe(4); expect((await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/snapshot?bars=${mints[9]}`, from("1.1.1.1")))).headers.get("cache-control")).toBe("no-store"); expect(await bars(mints[0]!, "1.1.1.1")).toBe(true); expect(await bars(mints[10]!, "2.2.2.2")).toBe(true); const other = 1;
  for (let i = 0; i < 60; i++) await chartOf(mints[0]!, "1.1.1.1", `&before=${1_000_000 + i}`); expect(reads()).toBe(30 + other); // 4 + 26
  for (const m of mints.slice(20)) await chartOf(m, "1.1.1.1"); expect(looked()).toBe(20 + other); // 4 + 16
  for (const m of mints.slice(20)) await bars(m, "1.1.1.1"); expect(reads()).toBe(30 + other);
});
