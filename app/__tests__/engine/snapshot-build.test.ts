// @vitest-environment node
/** every file holds ALL the reads it stands for, also on a server that built one a moment before (the scans are shared in memory for a minute, rent sizes for as long as the server lives) */
import { expect, it, vi } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";

const PROG = new PublicKey("11111111111111111111111111111111");
vi.mock("@/lib/engine/loader", () => ({ createEngineAdapter: async () => ({ info: async () => {}, getVault: async () => null }) }));
vi.mock("@/lib/engine/addons/loader", () => ({ createAddonsContext: async (conn: Connection) => ({ ctx: { conn, dep: {} } }) }));
vi.mock("@/lib/engine/addons/views/read", async () => {
  const { rentFor } = await vi.importActual<typeof import("@/lib/engine/rent")>("@/lib/engine/rent");
  const { sharedRead } = await vi.importActual<typeof import("@/lib/engine/poll")>("@/lib/engine/poll");
  return { listIncomplete: () => false, readMarketItems: async (ctx: { conn: Connection }) => { await rentFor(ctx.conn, 272); return sharedRead("gpa:test", 60_000, () => ctx.conn.getProgramAccounts(PROG)); } };
});
import { buildSnapshot, retryRefusedReads } from "@/lib/engine/snapshot-build";

it("the second file built within a minute holds the program scans and the rent sizes too", async () => {
  const rpc = (async (_u: unknown, i?: RequestInit) => { const q = JSON.parse(String(i?.body)) as { id: string; method: string }; return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: q.method === "getMinimumBalanceForRentExemption" ? 2_032_000 : [] }), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
  const build = () => buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never }), manifest: {} });
  for (const snap of [await build(), await build()]) for (const m of ["getProgramAccounts:", "getMinimumBalanceForRentExemption:"]) expect(Object.keys(snap.entries).some((k) => k.startsWith(m)), m).toBe(true);
});

it("a read the RPC refuses for a moment is asked again: the file is built with one call more, not started over", async () => {
  const build = async (refuse: number) => {
    const asked: string[] = [];
    const rpc = (async (_u: unknown, i?: RequestInit) => {
      const q = JSON.parse(String(i?.body)) as { id: string; method: string };
      asked.push(q.method);
      if (asked.length <= refuse) return new Response("{}", { status: 429 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: [] }), { headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const snap = await buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never, disableRetryOnRateLimit: true }), manifest: {} });
    return { asked, keys: Object.keys(snap.entries).map((k) => k.split(":")[0]) };
  };
  const calm = await build(0), busy = await build(1);
  expect(busy.keys).toEqual(calm.keys);
  expect(busy.asked).toEqual([calm.asked[0], ...calm.asked]);
});

it("the waits of one build are bounded, and only a 429 is asked again", async () => {
  const waits: number[] = [];
  let status = 429, n = 0;
  const f = retryRefusedReads((async () => { n++; return new Response("", { status }); }) as unknown as typeof fetch, async (ms) => { waits.push(ms); });
  for (let i = 0; i < 20; i++) expect((await f("http://rpc.test")).status).toBe(429);
  expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(5_000);
  status = 500; n = 0;
  expect((await f("http://rpc.test")).status).toBe(500);
  expect(n).toBe(1);
});
