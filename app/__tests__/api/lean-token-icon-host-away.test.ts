// @vitest-environment node
/** GET /api/lean/token-icon/<mint> when the host of the picture has a bad moment. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
const s = vi.hoisted(() => ({ host: 200 as number | "reset", asks: 0, /** per address, where a row has more than one host */ by: null as null | ((href: string) => number), url: null as null | ((mint: string) => string), second: null as null | ((mint: string) => string | null), others: [] as string[], /** the second source cannot be asked */ away: false }));
vi.mock("@/lib/token-logo", () => ({ resolveTokenLogo: async (mint: string, _who?: string, away?: () => void) => { s.others.push(mint); if (s.away) { away?.(); return null; } return s.second?.(mint) ?? null; } }));
vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: async (mint: string) => s.url?.(mint) ?? "https://pics.example/x.png" }));
vi.mock("node:https", async (o) => { const real = await o<object>(), request = (u: URL, _o: object, answer: (r: unknown) => void) => {
  s.asks++; const req = Object.assign(new EventEmitter(), { destroy() {}, end() { queueMicrotask(() => { const how = s.by?.(u.href) ?? s.host; if (how === "reset") { req.emit("error", Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })); return; }
    const res = Object.assign(new EventEmitter(), { statusCode: how, headers: {}, resume() {} }); answer(res); if (how === 200) { res.emit("data", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)])); res.emit("end"); } }); } }); return req; };
  return { ...real, request, default: { ...real, request } }; });
import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";
beforeEach(() => { __resetIconsForTest(); s.asks = 0; s.by = s.url = s.second = null; s.others = []; s.away = false; vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 }))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const ask = async (mint: string) => { const r = await GET(new NextRequest(`http://a.test/api/lean/token-icon/${mint}`), { params: Promise.resolve({ mint }) }); return `${r.status} (${r.headers.get("cache-control")!.split(",")[0]})`; };
async function moment(first: number | "reset") {
  const mint = Keypair.generate().publicKey.toBase58(); s.host = first; const a = await ask(mint); s.host = 200; await vi.advanceTimersByTimeAsync(61_000); const b = await ask(mint);
  console.log(`host answers ${first}: ${a} | it is well, a minute later: ${b} | asked ${s.asks} times`); return { a, b };
}
it("control: the host is well", async () => { expect((await moment(200)).b).toMatch(/^200/); });
it("control: the host has no such picture", async () => { const r = await moment(404); expect(r.a).toBe("404 (public)"); expect(r.b).toMatch(/^404/); expect(s.asks).toBe(1); });
for (const how of [503, 429, "reset"] as const) it(`the host has a bad moment: ${how}`, async () => { expect((await moment(how)).b).toMatch(/^200/); });

// rw-notes4273-1231-r2, X2: the second source answers ten times a minute, for all tokens together
it("ten tokens whose picture host stays down do not keep another token from the second source", async () => {
  const mint = () => Keypair.generate().publicKey.toBase58(), down = Array.from({ length: 10 }, mint), good = mint();
  s.url = (m) => (m === good ? "https://pics.example/none.png" : "https://down.example/x.png"); s.by = (href) => (href.includes("down.") ? 503 : href.includes("none") ? 404 : 200); s.second = (m) => (m === good ? "https://other.example/good.png" : null);
  let last = ""; for (let round = 0; round < 3; round++) { for (const m of down) await ask(m); last = await ask(good); await vi.advanceTimersByTimeAsync(61_000); }
  expect(last).toMatch(/^200/); expect(s.others.filter((m) => m !== good)).toHaveLength(10);
});
it("the second source's host has a bad moment: that is not \"no picture\" either", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); let busy = true;
  s.url = () => "https://pics.example/none.png"; s.second = () => "https://other.example/x.png"; s.by = (href) => (href.includes("none") ? 404 : busy ? 503 : 200);
  await ask(mint); busy = false; await vi.advanceTimersByTimeAsync(61_000); expect(await ask(mint)).toMatch(/^200/);
});

it("the token services are away and the second source says none: that is not \"no picture\"", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.url = () => { throw new Error("502"); }; s.by = () => 200;
  expect(await ask(mint)).toMatch(/^404/); s.url = null; await vi.advanceTimersByTimeAsync(61_000); expect(await ask(mint)).toMatch(/^200/);
});

// review-packs-1230, READ-attacker-75195e13 1 to 3
const NONE = "https://pics.example/none.png", PIC = "https://other.example/x.png", minutes = (n: number) => vi.advanceTimersByTimeAsync(n * 60_000 + 500);
it("the second source refuses once while the token services are away too: that costs a minute, not ten", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.url = () => { throw new Error("502"); }; s.second = () => PIC; s.by = () => 200; s.away = true;
  expect(await ask(mint)).toMatch(/^404/); s.away = false; await minutes(1); expect(await ask(mint)).toMatch(/^200/);
});
it("the first source says none and the second cannot be asked: that is not \"no picture\" either", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.url = () => NONE; s.second = () => PIC; s.by = (href) => (href.includes("none") ? 404 : 200); s.away = true;
  expect(await ask(mint)).toMatch(/^404/); s.away = false; await minutes(1); expect(await ask(mint)).toMatch(/^200/);
});
it("a second source that stays away is asked ever more rarely: ten times in an hour with a visitor every minute", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.url = () => NONE; s.by = () => 404; s.away = true; for (let i = 0; i < 60; i++) { await ask(mint); await minutes(1); } expect(s.others.length).toBeGreaterThanOrEqual(8); expect(s.others.length).toBeLessThanOrEqual(10);
});
it("the host is down for nine minutes and then has no such picture, which the second source has had since the first minute: shown after ten minutes, not nineteen, also out of a cache in between", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); let has = false, down = true; s.url = () => "https://pics.example/x.png"; s.second = () => (has ? PIC : null); s.by = (href) => (href.includes("other.") ? 200 : down ? 503 : 404);
  await ask(mint); has = true; await minutes(9); down = false; const r = await GET(new NextRequest(`http://a.test/api/lean/token-icon/${mint}`), { params: Promise.resolve({ mint }) });
  expect(r.status).toBe(404); expect(Number(/s-maxage=(\d+)/.exec(r.headers.get("cache-control")!)![1])).toBeLessThanOrEqual(60); await minutes(1); expect(await ask(mint)).toMatch(/^200/);
});
it("a \"none\" of the second source is kept for ten minutes and no longer", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); let has = false; s.url = () => "https://pics.example/x.png"; s.second = () => (has ? PIC : null); s.by = (href) => (href.includes("other.") ? 200 : 503);
  await ask(mint); has = true; await minutes(5); expect(await ask(mint)).toMatch(/^404/); expect(s.others).toHaveLength(1); await minutes(5); expect(await ask(mint)).toMatch(/^200/); expect(s.others).toHaveLength(2);
});
