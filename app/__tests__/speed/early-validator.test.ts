// @vitest-environment node
/** The files a page's headers ask for carry a validator where they may be kept, so WebKit keeps them for the <head> script (lib/etag.ts): same body, same word */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { etagOf } from "@/lib/etag";

const s = vi.hoisted(() => ({ build: null as null | (() => Promise<unknown>) }));
vi.mock("@/lib/engine/snapshot-build", () => ({ buildSnapshot: () => s.build!() }));
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true, leanDeploymentInline: () => "{}", leanDeploymentUrl: () => undefined }));

const file = () => ({ v: 1, at: Date.now(), entries: {}, heads: { m1: { n: "WIF", p: "2.00" } }, first: "m1", hist: { m1: ["/api/chart/MINT?timeframe=minute&aggregate=15&limit=1000", 2] } });
const ask = async (q: string) => { vi.resetModules(); const { GET } = await import("@/app/api/lean/snapshot/route"); const r = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/snapshot${q}`)); return { tag: r.headers.get("etag"), cache: r.headers.get("cache-control"), body: (await r.json()) as Record<string, unknown> }; };
let dir = "", bars = true;
beforeEach(() => { process.env.LEAN_KEPT_DIR = dir = mkdtempSync(join(tmpdir(), "early-validator-")); vi.useFakeTimers({ toFake: ["Date"] }); bars = true; s.build = async () => file(); vi.stubGlobal("fetch", vi.fn(async () => (bars ? { ok: true, json: async () => ({ at: Date.now() - 40_000, candles: [{ timestamp: 900_000, open: 1, high: 2, low: 1, close: 2, volume: 1 }] }) } : { ok: false, json: async () => ({}) }))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); delete process.env.LEAN_KEPT_DIR; rmSync(dir, { recursive: true, force: true }); });

it.each(["?head=m1", "?bars=m1"])("%s carries the word of its own body", async (q) => {
  const r = await ask(q);
  expect(r.tag).toBe(etagOf(r.body));
});
it("another body, another word", async () => {
  const a = await ask("?head=m1"); vi.setSystemTime(Date.now() + 60_000);
  expect((await ask("?head=m1")).tag).not.toBe(a.tag);
});
it.each([["a market nobody knows", "?head=nope"], ["no bars", "?bars=nope"]])("%s: nothing to keep, no word", async (_, q) => { expect((await ask(q)).tag).toBeNull(); });
it("bars that can not be read: no word", async () => { bars = false; const r = await ask("?bars=m1"); expect([r.tag, r.body.pic]).toEqual([null, undefined]); });
