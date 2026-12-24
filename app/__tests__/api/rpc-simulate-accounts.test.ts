// @vitest-environment node
/**
 * The public /api/rpc proxy forwards a simulateTransaction with its `accounts` option (the withdraw flow asks for the wallet's USDC account after the run)
 * to the upstream UNCHANGED, and hands the post-state back (council lpe1222-r1 F9: this path was cited in the claims but had no test).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { CLUSTER_GENESIS } from "@/lib/rpc-upstreams";

let upstream: { method: string; params: unknown[] }[];
const realFetch = global.fetch;
beforeEach(() => {
  upstream = [];
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
  vi.stubEnv("RPC_COALESCE_ACCOUNT_INFO", "0");
  global.fetch = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
    const b = JSON.parse(String(init?.body)) as { method: string; id: unknown; params: unknown[] };
    upstream.push({ method: b.method, params: b.params });
    const result = b.method === "getGenesisHash" ? CLUSTER_GENESIS.devnet : { context: { slot: 9 }, value: { err: null, logs: [], unitsConsumed: 1, accounts: [{ data: ["AAAA", "base64"], owner: "11111111111111111111111111111111", lamports: 1, executable: false, rentEpoch: 0 }] } };
    return { status: 200, headers: new Headers(), json: async () => ({ jsonrpc: "2.0", id: b.id, result }) } as unknown as Response;
  }) as typeof fetch;
});
afterEach(() => { global.fetch = realFetch; vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe("/api/rpc simulateTransaction with accounts", () => {
  it("forwards the accounts option as sent and returns the post-state", async () => {
    const { POST } = await import("../../app/api/rpc/route");
    const opts = { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", encoding: "base64", accounts: { encoding: "base64", addresses: ["So11111111111111111111111111111111111111112"] } };
    const res = await POST(new NextRequest("http://localhost/api/rpc", { method: "POST", headers: { "content-type": "application/json", origin: "https://api.percolatorlaunch.com" }, body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "simulateTransaction", params: ["AQAB", opts] }) }));
    expect(res.status).toBe(200);
    const sim = upstream.find((u) => u.method === "simulateTransaction");
    expect(sim?.params[1]).toEqual(opts);
    const j = await res.json();
    expect(j.result.value.accounts[0].data[0]).toBe("AAAA");
  });
});
