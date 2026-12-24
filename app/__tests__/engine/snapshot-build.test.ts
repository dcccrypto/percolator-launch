// @vitest-environment node
/** every file holds ALL the reads it stands for, also on a server that built one a moment before (the scans are shared in memory for a minute) */
import { expect, it, vi } from "vitest";
import { Connection, PublicKey } from "@solana/web3.js";

const PROG = new PublicKey("11111111111111111111111111111111");
vi.mock("@/lib/engine/loader", () => ({ createEngineAdapter: async () => ({ info: async () => {}, getVault: async () => null }) }));
vi.mock("@/lib/engine/addons/loader", () => ({ createAddonsContext: async (conn: Connection) => ({ ctx: { conn, dep: {} } }) }));
vi.mock("@/lib/engine/addons/views/read", async () => {
  const { sharedRead } = await vi.importActual<typeof import("@/lib/engine/poll")>("@/lib/engine/poll");
  return { listIncomplete: () => false, readMarketItems: (ctx: { conn: Connection }) => sharedRead("gpa:test", 60_000, () => ctx.conn.getProgramAccounts(PROG)) };
});
import { buildSnapshot } from "@/lib/engine/snapshot-build";

it("the second file built within a minute holds the program scans too", async () => {
  const rpc = (async (_u: unknown, i?: RequestInit) => { const q = JSON.parse(String(i?.body)) as { id: string }; return new Response(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: [] }), { headers: { "content-type": "application/json" } }); }) as typeof fetch;
  const build = () => buildSnapshot({ connect: (wrap) => new Connection("http://rpc.test", { fetch: wrap(rpc) as never }), manifest: {} });
  for (const snap of [await build(), await build()]) expect(Object.keys(snap.entries).some((k) => k.startsWith("getProgramAccounts:"))).toBe(true);
});
