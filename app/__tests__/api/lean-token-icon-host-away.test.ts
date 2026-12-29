// @vitest-environment node
/** launch#4244, found and written by 0x-SquidSol: GET /api/lean/token-icon/<mint> when the host of the picture has a bad moment. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
const s = vi.hoisted(() => ({ host: 200 as number | "reset" | "large", asks: 0 }));
vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: async () => "https://pics.example/x.png" }));
vi.mock("node:https", async (o) => { const real = await o<object>(), request = (_u: URL, _o: object, answer: (r: unknown) => void) => {
  s.asks++; const req = Object.assign(new EventEmitter(), { destroy() {}, end() { queueMicrotask(() => { if (s.host === "reset") { req.emit("error", Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })); return; }
    const res = Object.assign(new EventEmitter(), { statusCode: s.host === "large" ? 200 : s.host, headers: {}, resume() {} }); answer(res); if (s.host === 200 || s.host === "large") { res.emit("data", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(s.host === 200 ? 20 : 3_000_000)])); res.emit("end"); } }); } }); return req; };
  return { ...real, request, default: { ...real, request } }; });
import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";
beforeEach(() => { __resetIconsForTest(); s.asks = 0; vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 }))); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const ask = async (mint: string) => { const r = await GET(new NextRequest(`http://a.test/api/lean/token-icon/${mint}`), { params: Promise.resolve({ mint }) }); return `${r.status} (${r.headers.get("cache-control")!.split(", ").slice(0, 2).join(" ")})`; };
async function moment(first: typeof s.host) {
  const mint = Keypair.generate().publicKey.toBase58(); s.host = first; const a = await ask(mint); s.host = 200; await vi.advanceTimersByTimeAsync(61_000); const b = await ask(mint);
  console.log(`host answers ${first}: ${a} | it is well, a minute later: ${b} | asked ${s.asks} times`); return { a, b };
}
it("control: the host is well", async () => { expect((await moment(200)).b).toMatch(/^200/); });
for (const how of [404, "large"] as const) it(`control: the host has no picture that can be shown: ${how}`, async () => { const r = await moment(how); expect(r.a).toBe("404 (public max-age=600)"); expect(r.b).toBe(r.a); expect(s.asks).toBe(1); });
for (const how of [503, 429, "reset"] as const) it(`the host has a bad moment: ${how}`, async () => { expect((await moment(how)).b).toMatch(/^200/); });
it("a host that stays away is asked less and less, so it does not use up the second source for the others", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.host = "reset"; for (let min = 0; min < 70; min++) { expect(await ask(mint)).toMatch(/^404/); await vi.advanceTimersByTimeAsync(60_001); }
  expect(s.asks).toBeLessThanOrEqual(10); s.host = 200; await vi.advanceTimersByTimeAsync(600_000); expect(await ask(mint)).toMatch(/^200/);
});
it("in that minute nobody is asked again, the answer says \"not known\" and not \"none\", also when the second source had no question left; only the two whose turn did not come are asked at the next look", async () => {
  s.host = 503; const mints = Array.from({ length: 12 }, () => Keypair.generate().publicKey.toBase58()); // the second source takes ten questions a minute
  for (let i = 0; i < 2; i++) for (const m of mints) expect(await ask(m)).toBe("404 (public max-age=60)"); expect(s.asks).toBe(12 + 2);
});
it("a token that had no picture, and whose host then has a bad moment: that wait starts at a minute", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.host = 404; await ask(mint); await vi.advanceTimersByTimeAsync(601_000); s.host = 503; expect(await ask(mint)).toBe("404 (public max-age=60)");
  s.host = 200; await vi.advanceTimersByTimeAsync(61_000); expect(await ask(mint)).toMatch(/^200/);
});
