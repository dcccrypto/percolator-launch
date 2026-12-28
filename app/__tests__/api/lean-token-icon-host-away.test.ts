// @vitest-environment node
/** launch#4244, found and written by 0x-SquidSol: GET /api/lean/token-icon/<mint> when the host of the picture has a bad moment. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
const s = vi.hoisted(() => ({ host: 200 as number | "reset", asks: 0 }));
vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: async () => "https://pics.example/x.png" }));
vi.mock("node:https", async (o) => { const real = await o<object>(), request = (_u: URL, _o: object, answer: (r: unknown) => void) => {
  s.asks++; const req = Object.assign(new EventEmitter(), { destroy() {}, end() { queueMicrotask(() => { if (s.host === "reset") { req.emit("error", Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })); return; }
    const res = Object.assign(new EventEmitter(), { statusCode: s.host, headers: {}, resume() {} }); answer(res); if (s.host === 200) { res.emit("data", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)])); res.emit("end"); } }); } }); return req; };
  return { ...real, request, default: { ...real, request } }; });
import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";
beforeEach(() => { __resetIconsForTest(); s.asks = 0; vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 }))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const ask = async (mint: string) => { const r = await GET(new NextRequest(`http://a.test/api/lean/token-icon/${mint}`), { params: Promise.resolve({ mint }) }); return `${r.status} (${r.headers.get("cache-control")!.split(",")[0]})`; };
async function moment(first: number | "reset") {
  const mint = Keypair.generate().publicKey.toBase58(); s.host = first; const a = await ask(mint); s.host = 200; await vi.advanceTimersByTimeAsync(61_000); const b = await ask(mint);
  console.log(`host answers ${first}: ${a} | it is well, a minute later: ${b} | asked ${s.asks} times`); return { a, b };
}
it("control: the host is well", async () => { expect((await moment(200)).b).toMatch(/^200/); });
it("control: the host has no such picture", async () => { const r = await moment(404); expect(r.a).toBe("404 (public)"); expect(r.b).toMatch(/^404/); expect(s.asks).toBe(1); });
for (const how of [503, 429, "reset"] as const) it(`the host has a bad moment: ${how}`, async () => { expect((await moment(how)).b).toMatch(/^200/); });
it("a host that stays away is asked less and less, so it does not use up the second source for the others", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.host = "reset"; for (let min = 0; min < 60; min++) { expect(await ask(mint)).toMatch(/^404/); await vi.advanceTimersByTimeAsync(60_001); }
  expect(s.asks).toBeLessThanOrEqual(9); s.host = 200; await vi.advanceTimersByTimeAsync(600_000); expect(await ask(mint)).toMatch(/^200/);
});
