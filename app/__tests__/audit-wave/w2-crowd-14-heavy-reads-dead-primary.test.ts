// aw2-app-crowd-1225-14: a primary node that is down is set aside by heavy reads too; a slow or failing answer to a heavy read still is not held against it.
import { describe, it, expect } from "vitest";
import { UpstreamPool, type UpstreamSpec } from "@/lib/rpc-upstreams";

const upstreams: UpstreamSpec[] = [
  { id: "primary", url: "https://primary.rpc.test", headers: {}, primary: true },
  { id: "fallback", url: "https://api.devnet.solana.com", headers: {}, primary: false, builtin: true },
];
const METHODS = ["getMultipleAccounts", "getProgramAccounts", "getSignaturesForAddress"];
async function run(primary: () => Promise<Response>) {
  let hits = 0;
  const pool = new UpstreamPool({ fetchImpl: async (input) => { if (String(input).includes("primary")) { hits++; return primary(); } return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: [] }), { status: 200 }); } });
  for (let i = 0; i < 10; i++) await pool.post(upstreams, { jsonrpc: "2.0", id: i, method: METHODS[i % 3], params: [] }, "devnet");
  return { hits, cooling: pool.isCooling(upstreams[0]!) };
}

describe("crowd-14: heavy reads and a dead primary", () => {
  it.each([502, 503])("answers %i: set aside after the second", async (status) => {
    expect(await run(async () => new Response("down", { status }))).toEqual({ hits: 2, cooling: true });
  });
  it("refuses the connection: set aside after the second", async () => {
    expect(await run(async () => { throw new TypeError("fetch failed", { cause: { code: "ECONNREFUSED" } }); })).toEqual({ hits: 2, cooling: true });
  });
  it.each([500, 504])("answers %i to a heavy read: the request may be the cause, not held against it", async (status) => {
    expect(await run(async () => new Response("slow", { status }))).toEqual({ hits: 10, cooling: false });
  });
});
