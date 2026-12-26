// @vitest-environment node
// aw2-app-crowd-1225-09: a failed look is not kept at the edge for ten minutes.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

describe("aw2-crowd-11: GET /api/lean/qualifying CDN-caches empty results[] for 10-20 minutes after a 1-minute DexScreener/mainnet-RPC outage", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.restoreAllMocks();
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.LEAN_PUSHFEED_PROGRAM = Keypair.generate().publicKey.toBase58();
    process.env.LEAN_PUSHFEED_SET = Keypair.generate().publicKey.toBase58();
    process.env.LEAN_FEED_ADMIN_KEYPAIR = JSON.stringify(Array.from(Keypair.generate().secretKey));
    process.env.DEVNET_RPC_URL = "http://127.0.0.1:27209";
    process.env.DEVNET_RPC_FALLBACK_URLS = "";
  });

  it("control: when Jupiter trending throws (upstream down), route returns 503 with short s-maxage=30 (does not cache 200 empty for 10 min)", async () => {
    vi.doMock("@/lib/server-rpc", () => ({
      getServerConnection: () => ({ getGenesisHash: async () => DEVNET_GENESIS_HASH }),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Service Unavailable", { status: 503 })),
    );

    const { GET } = await import("@/app/api/lean/qualifying/route");
    const r = await GET();
    expect(r.status).toBe(503);
    expect(r.headers.get("cache-control")).toContain("s-maxage=30");
  });

  it("repro: when Jupiter trending succeeds but DexScreener fails for 1 min, route returns HTTP 200 { results: [] } WITH s-maxage=600, stale-while-revalidate=600 (10-20 min empty /create page!)", async () => {
    const trendingMints = Array.from({ length: 4 }, () => Keypair.generate().publicKey.toBase58());
    vi.doMock("@/lib/server-rpc", () => ({
      getServerConnection: () => ({ getGenesisHash: async () => DEVNET_GENESIS_HASH }),
    }));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("toptrending")) {
          return new Response(
            JSON.stringify(
              trendingMints.map((id, i) => ({
                id,
                symbol: `TR${i}`,
                name: `Trend ${i}`,
                icon: null,
                decimals: 6,
                holderCount: 1000,
                isVerified: true,
                firstPool: { createdAt: new Date(Date.now() - 100 * 3_600_000).toISOString() },
                usdPrice: 2.0,
              })),
            ),
            { status: 200 },
          );
        }
        if (url.includes("api.dexscreener.com")) {
          // 1-minute DexScreener outage -> collectFacts(..., partial=true) marks every token unchecked!
          return new Response("Bad Gateway", { status: 502 });
        }
        // Mainnet RPC getMultipleAccounts
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: trendingMints.map(() => null) } }), { status: 200 });
      }),
    );

    const { GET } = await import("@/app/api/lean/qualifying/route");
    const r = await GET();
    const body = (await r.json()) as { results?: unknown[] };
    const cc = r.headers.get("cache-control") ?? "";

    expect(body.results).toEqual([]);
    // EXPECTED: empty results[] must NOT be CDN-cached for 600s + 600s SWR (10-20 minutes)!
    // ACTUAL: status 200 with Cache-Control: "public, s-maxage=600, stale-while-revalidate=600"!
    expect(cc).not.toContain("s-maxage=600");
  });
});
