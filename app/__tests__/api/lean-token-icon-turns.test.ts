// @vitest-environment node
/** launch#4239, round 7 (R1): the pictures' host is away and one visitor's page shows many tokens. The second source takes three questions a minute from one visitor: whose turn did not come does not wait for it, and who had its turn does not take the others'. No picture may come later than in the launch app (559c1bef0), whose minutes stand here as numbers. */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
const s = vi.hoisted(() => ({ down: true, knows: (_m: string): boolean => true, second: [] as string[], first: [] as string[], lists: true, size: 20, none: new Set<string>() }));
vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: async (m: string) => { s.first.push(m); if (!s.lists) throw new Error("away"); return s.none.has(m) ? null : "https://first.example/x.png"; } }));
vi.mock("@/lib/token-logo", () => ({ resolveTokenLogo: async (m: string) => { s.second.push(m); return s.knows(m) ? "https://second.example/y.png" : null; } }));
vi.mock("node:https", async (o) => { const real = await o<object>(), request = (u: { host?: string }, _o: object, answer: (r: unknown) => void) => {
  const first = String(u?.host ?? u).includes("first"), req = Object.assign(new EventEmitter(), { destroy() {}, end() { queueMicrotask(() => { const res = Object.assign(new EventEmitter(), { statusCode: first && s.down ? 503 : 200, headers: {}, resume() {} }); answer(res);
    if (res.statusCode === 200) { res.emit("data", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.alloc(s.size)])); res.emit("end"); } }); } }); return req; };
  return { ...real, request, default: { ...real, request } }; });
import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";
beforeEach(() => { __resetIconsForTest(); s.second = []; s.first = []; s.down = true; s.lists = true; s.size = 20; s.none = new Set(); vi.useFakeTimers(); }); afterEach(() => { vi.useRealTimers(); });
const ip = "198.51.100.9", ask = async (mint: string) => (await GET(new NextRequest(`http://a.test/api/lean/token-icon/${mint}`, { headers: { "x-forwarded-for": ip, "x-real-ip": ip, "x-vercel-forwarded-for": ip } }), { params: Promise.resolve({ mint }) })).status;
/** the minute at which each of `n` pictures is there, the page asks for all that are missing once a minute */
async function minutes(n: number, down: number, knows: (i: number) => boolean): Promise<number[]> {
  const all = Array.from({ length: n }, () => Keypair.generate().publicKey.toBase58()), at = all.map(() => Infinity); s.knows = (m) => knows(all.indexOf(m));
  for (let min = 0; min < 60 && at.includes(Infinity); min++) { s.down = min < down; for (const [i, m] of all.entries()) if (at[i] === Infinity && (await ask(m)) === 200) at[i] = min; await vi.advanceTimersByTimeAsync(60_001); }
  return at;
}
const last = (at: number[]) => Math.max(...at);
it("the second source has them all: three a minute, the last of 24 after 7 minutes, however long the host is away", async () => {
  expect(last(await minutes(24, 30, () => true))).toBe(7); __resetIconsForTest(); expect(last(await minutes(24, 5, () => true))).toBeLessThanOrEqual(5);
});
it("the second source has none: all are there when the host is back, or four minutes after it at most", async () => {
  expect(last(await minutes(3, 5, () => false))).toBeLessThanOrEqual(7); __resetIconsForTest(); expect(last(await minutes(24, 5, () => false))).toBeLessThanOrEqual(9);
});
it("tokens that the second source does not have take no second turn from those that it has", async () => {
  // the first three are asked, and are not to be found: 4 to 24 come three a minute behind them
  const at = await minutes(24, 30, (i) => i >= 3); expect(at.slice(3)).toEqual(Array.from({ length: 21 }, (_, i) => 1 + Math.floor(i / 3)));
});
it("a token that the second source did not have: its host is asked after 1, 2, 4 and 3 minutes, the second source once in ten", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.knows = () => false; const when: number[] = [], two: number[] = [];
  for (let min = 0; min < 21; min++) { const a = s.first.length, b = s.second.length; await ask(mint); if (s.first.length > a) when.push(min); if (s.second.length > b) two.push(min); await vi.advanceTimersByTimeAsync(60_001); }
  expect(when).toEqual([0, 1, 3, 7, 10, 20]); expect(two).toEqual([0, 10, 20]);
});
it("the token list itself is away: nobody knows whether there is a picture, so the second source is asked at every look", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.knows = () => false; s.lists = false; for (let i = 0; i < 3; i++) { expect(await ask(mint)).toBe(404); await vi.advanceTimersByTimeAsync(1_000); }
  expect(s.second.length).toBe(3); s.lists = true; s.down = false; expect(await ask(mint)).toBe(200);
});
it("round 8, S1: a picture that only the second source has, pushed out of the store by others: it is there again at the next look", async () => {
  const mint = Keypair.generate().publicKey.toBase58(); s.none.add(mint); s.down = false; s.knows = () => true; s.size = 1_000_000; expect(await ask(mint)).toBe(200);
  for (let min = 1; min < 10; min++) { for (let i = 0; i < 45; i++) await ask(Keypair.generate().publicKey.toBase58()); expect([min, await ask(mint)]).toEqual([min, 200]); await vi.advanceTimersByTimeAsync(60_001); }
  expect(s.second.length).toBe(10); // it was gone each time
});
