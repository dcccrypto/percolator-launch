// aw2-app-crowd-1225-03: picture lookups of one caller do not stand in front of a launch.
import { describe, it, expect, beforeEach, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { collectFacts, resetCollectCache } from "@/lib/feeds/collect";
import { GET as iconGet, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";

describe("aw2-crowd-03: Single-IP /api/lean/token-icon flood queues serial jupByMint batches that stall market creation (collectFacts)", () => {
  beforeEach(() => {
    resetCollectCache();
    __resetIconsForTest();
    vi.restoreAllMocks();
  });

  it("control: without an icon flood, collectFacts([honestMint]) resolves in 1 Jupiter batch (~50ms)", async () => {
    const honestMint = Keypair.generate().publicKey.toBase58();
    let jupBatchCalls = 0;

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/tokens/v2/search")) {
          jupBatchCalls++;
          await new Promise((r) => setTimeout(r, 40));
          return new Response(
            JSON.stringify([
              { id: honestMint, symbol: "HONEST", name: "Honest Token", icon: null, decimals: 6, isVerified: true, usdPrice: 1.5 },
            ]),
            { status: 200 },
          );
        }
        if (url.includes("api.dexscreener.com")) return new Response(JSON.stringify([]), { status: 200 });
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
      }),
    );

    const t0 = Date.now();
    const [facts] = await collectFacts([honestMint]);
    const elapsed = Date.now() - t0;

    expect(facts!.symbol).toBe("HONEST");
    expect(jupBatchCalls).toBe(1);
    expect(elapsed).toBeLessThan(200);
  });

  it("repro: 1 IP sending 500 random /api/lean/token-icon/<mint> requests (within middleware's 600/min limit) stalls an honest creator's collectFacts behind 5 serial Jupiter batches", async () => {
    const honestMint = Keypair.generate().publicKey.toBase58();
    const attackerMints = Array.from({ length: 500 }, () => Keypair.generate().publicKey.toBase58());
    let jupBatchCalls = 0;

    // Each Jupiter batch takes 120ms (in real keyless Jupiter at 1 req/s + 429 retries, each batch takes 1,000-4,000ms)
    const JUP_LATENCY_MS = 120;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/tokens/v2/search")) {
          jupBatchCalls++;
          await new Promise((r) => setTimeout(r, JUP_LATENCY_MS));
          if (url.includes(honestMint)) {
            return new Response(
              JSON.stringify([
                { id: honestMint, symbol: "HONEST", name: "Honest Token", icon: null, decimals: 6, isVerified: true, usdPrice: 1.5 },
              ]),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify([]), { status: 200 });
        }
        if (url.includes("api.dexscreener.com")) return new Response(JSON.stringify([]), { status: 200 });
        if (url.includes("api.geckoterminal.com")) return new Response("not found", { status: 404 });
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
      }),
    );

    // Attacker fires 500 icon requests from 1 IP (middleware allows 600/min for /api/lean/token-icon/*)
    const flood = attackerMints.map((m) =>
      iconGet(
        new NextRequest(`https://devnet.percolator.trade/api/lean/token-icon/${m}`, {
          headers: { "x-forwarded-for": "203.0.113.55" },
        }),
        { params: Promise.resolve({ mint: m }) },
      ),
    );

    // 10ms later, an honest creator on a different IP tries to launch a market (POST /api/lean/feeds -> collectFacts([honestMint]))
    await new Promise((r) => setTimeout(r, 10));
    const t0 = Date.now();
    const [facts] = await collectFacts([honestMint]);
    const creatorWaitMs = Date.now() - t0;

    await Promise.all(flood);

    expect(facts!.symbol).toBe("HONEST");
    // EXPECTED: an unauthenticated icon flood on another route must NOT queue market creation behind 5+ serial attacker batches
    // ACTUAL: jupByMint chains all 5 attacker batches + creator's batch serially on global `flying`, so creator waits > 5 * JUP_LATENCY_MS!
    expect(creatorWaitMs).toBeLessThan(JUP_LATENCY_MS * 2.5);
  });
});
