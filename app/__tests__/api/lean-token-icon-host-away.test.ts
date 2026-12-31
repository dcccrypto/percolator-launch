// @vitest-environment node
/** GET /api/lean/token-icon/<mint> when the host of the picture has a bad moment. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
const s = vi.hoisted(() => ({ host: 200 as number | "reset", asks: 0, /** per address, where a row has more than one host */ by: null as null | ((href: string) => number), url: null as null | ((mint: string) => string), second: null as null | ((mint: string) => string | null), others: [] as string[] }));
vi.mock("@/lib/token-logo", () => ({ resolveTokenLogo: async (mint: string) => { s.others.push(mint); return s.second?.(mint) ?? null; } }));
vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: async (mint: string) => s.url?.(mint) ?? "https://pics.example/x.png" }));
vi.mock("node:https", async (o) => { const real = await o<object>(), request = (u: URL, _o: object, answer: (r: unknown) => void) => {
  s.asks++; const req = Object.assign(new EventEmitter(), { destroy() {}, end() { queueMicrotask(() => { const how = s.by?.(u.href) ?? s.host; if (how === "reset") { req.emit("error", Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })); return; }
    const res = Object.assign(new EventEmitter(), { statusCode: how, headers: {}, resume() {} }); answer(res); if (how === 200) { res.emit("data", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(20)])); res.emit("end"); } }); } }); return req; };
  return { ...real, request, default: { ...real, request } }; });
import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";
beforeEach(() => { __resetIconsForTest(); s.asks = 0; s.by = s.url = s.second = null; s.others = []; vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 }))); });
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
