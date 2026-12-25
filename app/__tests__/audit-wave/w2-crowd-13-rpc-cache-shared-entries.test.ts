// @vitest-environment node
// aw2-app-crowd-1225-13: every visitor's own reads do not push out what all of them share.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

describe("aw2-crowd-15: /api/rpc FIFO 500-entry cache is thrashed by 300 visitors' per-wallet reads, evicting shared 1h getGenesisHash & getProgramAccounts", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.RPC_RATE_LIMIT_PER_WINDOW = "off";
    process.env.RPC_COALESCE_ACCOUNT_INFO = "0";
    process.env.DEVNET_RPC_URL = "https://primary.devnet.test";
    process.env.DEVNET_RPC_FALLBACK_URLS = "";
  });

  it("control: without 500 unique wallet reads, getGenesisHash (1-hour TTL) is served from cache with 1 upstream call", async () => {
    let genesisCalls = 0;
    const up = await import("@/lib/rpc-upstreams");
    up.__setSharedUpstreamPoolForTest(
      new up.UpstreamPool({
        fetchImpl: async (_u, init) => {
          const b = JSON.parse(String(init?.body ?? "{}")) as { id: unknown; method: string };
          if (b.method === "getGenesisHash") {
            genesisCalls++;
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: DEVNET_GENESIS_HASH }), { status: 200 });
          }
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: { context: { slot: 1 }, value: 0 } }), { status: 200 });
        },
      }),
    );
    const { POST } = await import("@/app/api/rpc/route");
    const req = (method: string, params: unknown[]) =>
      POST(
        new NextRequest("https://devnet.percolator.trade/api/rpc", {
          method: "POST",
          headers: { origin: "https://devnet.percolator.trade", host: "devnet.percolator.trade", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );

    await req("getGenesisHash", []);
    for (let i = 0; i < 10; i++) await req("getGenesisHash", []);
    expect(genesisCalls).toBe(1);
  });

  it("repro: 300 visitors reading their own wallet balance + token balance (600 entries > MAX_CACHE_SIZE=500) evict shared 1h getGenesisHash even when accessed repeatedly", async () => {
    let genesisCalls = 0;
    const up = await import("@/lib/rpc-upstreams");
    up.__setSharedUpstreamPoolForTest(
      new up.UpstreamPool({
        fetchImpl: async (_u, init) => {
          const b = JSON.parse(String(init?.body ?? "{}")) as { id: unknown; method: string };
          if (b.method === "getGenesisHash") {
            genesisCalls++;
            return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: DEVNET_GENESIS_HASH }), { status: 200 });
          }
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: b.id, result: { context: { slot: 1 }, value: 0 } }), { status: 200 });
        },
      }),
    );
    const { POST } = await import("@/app/api/rpc/route");
    const req = (method: string, params: unknown[]) =>
      POST(
        new NextRequest("https://devnet.percolator.trade/api/rpc", {
          method: "POST",
          headers: { origin: "https://devnet.percolator.trade", host: "devnet.percolator.trade", "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
        }),
      );

    await req("getGenesisHash", []);
    expect(genesisCalls).toBe(1);

    // 300 visitors each check their wallet SOL balance and USDC token balance (600 distinct keys in 1 second)
    // Even if visitors ALSO read getGenesisHash continuously, FIFO never refreshes recency -> evicted!
    for (let i = 0; i < 300; i++) {
      const pk = Keypair.generate().publicKey.toBase58();
      await req("getBalance", [pk]);
      await req("getTokenAccountBalance", [pk]);
      if (i % 50 === 0) await req("getGenesisHash", []);
    }

    await req("getGenesisHash", []);
    // EXPECTED: heavily-used 1-hour getGenesisHash stays cached (1 call)
    // ACTUAL: FIFO eviction drops getGenesisHash after 500 user-specific entries -> genesisCalls === 2!
    expect(genesisCalls).toBe(1);
  });
});
