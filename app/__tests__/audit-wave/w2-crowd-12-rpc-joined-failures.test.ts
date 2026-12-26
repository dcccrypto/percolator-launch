// @vitest-environment node
// aw2-app-crowd-1225-12: joined reads keep the rate limit a rate limit, keep what was read, and all get the last good answer.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { createAccountInfoCoalescer } from "@/lib/rpc-coalesce";
import { UpstreamRateLimitedError } from "@/lib/rpc-upstreams";

describe("aw2-crowd-13: /api/rpc getAccountInfo coalescer swallows 429 as HTTP 200 -32603, fails all chunks on one error, and deduped callers skip staleAnswer", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.RPC_RATE_LIMIT_PER_WINDOW = "off";
    process.env.RPC_COALESCE_ACCOUNT_INFO = "1";
    process.env.DEVNET_RPC_URL = "https://primary.devnet.test";
    process.env.DEVNET_RPC_FALLBACK_URLS = "";
  });

  it("13a-control: when all upstreams return HTTP 429 on getBalance (non-coalesced), /api/rpc returns HTTP 429 with code -32429", async () => {
    const up = await import("@/lib/rpc-upstreams");
    up.__setSharedUpstreamPoolForTest(
      new up.UpstreamPool({
        fetchImpl: async () => new Response("Too Many Requests", { status: 429 }),
      }),
    );
    const { POST } = await import("@/app/api/rpc/route");
    const pk = Keypair.generate().publicKey.toBase58();

    const r = await POST(
      new NextRequest("https://devnet.percolator.trade/api/rpc", {
        method: "POST",
        headers: { origin: "https://devnet.percolator.trade", host: "devnet.percolator.trade", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [pk] }),
      }),
    );
    const j = (await r.json()) as { error?: { code?: number } };
    expect(r.status).toBe(429);
    expect(j.error?.code).toBe(-32429);
  });

  it("13a-repro: when all upstreams return HTTP 429 on getAccountInfo (coalesced), /api/rpc swallows UpstreamRateLimitedError and returns HTTP 200 with -32603", async () => {
    const up = await import("@/lib/rpc-upstreams");
    up.__setSharedUpstreamPoolForTest(
      new up.UpstreamPool({
        fetchImpl: async () => new Response("Too Many Requests", { status: 429 }),
      }),
    );
    const { POST } = await import("@/app/api/rpc/route");
    const pk = Keypair.generate().publicKey.toBase58();

    const r = await POST(
      new NextRequest("https://devnet.percolator.trade/api/rpc", {
        method: "POST",
        headers: { origin: "https://devnet.percolator.trade", host: "devnet.percolator.trade", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [pk, { encoding: "base64" }] }),
      }),
    );
    const j = (await r.json()) as { error?: { code?: number } };

    // EXPECTED: HTTP 429 with code -32429 (matching getBalance, so web3.js backs off and UI says "network busy")
    // ACTUAL: coalescer catches UpstreamRateLimitedError -> resolves { error: { code: -32603 } } -> HTTP 200!
    expect(r.status).toBe(429);
    expect(j.error?.code).toBe(-32429);
  });

  it("13b-repro: with 150 concurrent unique getAccountInfo reads (2 chunks), a failure on chunk 2 discards all 100 valid results from chunk 1", async () => {
    let chunkCall = 0;
    const coalescer = createAccountInfoCoalescer(async (body) => {
      chunkCall++;
      const keys = body.params[0] as string[];
      if (chunkCall === 1) {
        return {
          jsonrpc: "2.0",
          id: body.id,
          result: { context: { slot: 100 }, value: keys.map(() => ({ lamports: 1000, data: ["", "base64"], owner: "11111111111111111111111111111111", executable: false })) },
        };
      }
      throw new UpstreamRateLimitedError();
    }, 5);

    const keys = Array.from({ length: 150 }, () => Keypair.generate().publicKey.toBase58());
    const results = await Promise.all(keys.map((k, i) => coalescer.read(k, { encoding: "base64" }, i)));

    const chunk1Ok = results.slice(0, 100).filter((r) => !r.error && r.result !== undefined).length;
    // EXPECTED: chunk 1's 100 already-fetched accounts succeed even if chunk 2 fails.
    // ACTUAL: chunk1Ok === 0 (all 150 waiters receive error -32603)!
    expect(chunk1Ok).toBe(100);
  });

  it("13c-repro: when a cached static account fails upstream while 2 callers request it concurrently, leader gets staleAnswer while deduped follower gets error -32603", async () => {
    const staticPk = Keypair.generate().publicKey.toBase58();
    process.env.LEAN_STATIC_ACCOUNTS = staticPk;
    process.env.LEAN_STALE_IF_ERROR_MS = "600000";
    process.env.RPC_COALESCE_ACCOUNT_INFO = "0";

    let failNow = false;
    const up = await import("@/lib/rpc-upstreams");
    up.__setSharedUpstreamPoolForTest(
      new up.UpstreamPool({
        fetchImpl: async () => {
          await new Promise((r) => setTimeout(r, 30));
          if (failNow) return new Response("Server Error", { status: 500 });
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: { context: { slot: 100 }, value: { lamports: 5000, data: ["AQ==", "base64"], owner: "11111111111111111111111111111111", executable: false } },
            }),
            { status: 200 },
          );
        },
      }),
    );
    const { POST } = await import("@/app/api/rpc/route");

    const mkReq = (id: number) =>
      new NextRequest("https://devnet.percolator.trade/api/rpc", {
        method: "POST",
        headers: { origin: "https://devnet.percolator.trade", host: "devnet.percolator.trade", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id, method: "getAccountInfo", params: [staticPk, { encoding: "base64" }] }),
      });

    // Warm staleStore
    const r0 = await POST(mkReq(0));
    expect(r0.status).toBe(200);
    expect(((await r0.json()) as { result?: unknown }).result).toBeDefined();

    // Advance past 60s TTL of LEAN_STATIC_ACCOUNTS so cache expires while staleStore (10 min) is still valid
    const origNow = Date.now;
    Date.now = () => origNow() + 65_000;
    try {
      failNow = true;
      const [resLeader, resFollower] = await Promise.all([POST(mkReq(1)), POST(mkReq(2))]);
      const jLeader = (await resLeader.json()) as { result?: unknown; error?: unknown };
      const jFollower = (await resFollower.json()) as { result?: unknown; error?: unknown };

      expect(jLeader.result).toBeDefined();
      expect(jFollower.result).toBeDefined();
    } finally {
      Date.now = origNow;
    }
  });
});
