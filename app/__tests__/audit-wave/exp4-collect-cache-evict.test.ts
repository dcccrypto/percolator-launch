import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair } from "@solana/web3.js";
import { collectFacts, jupSearch, resetCollectCache } from "@/lib/feeds/collect";

describe("Idea #4: Shared 500-entry cache in collect.ts lets search queries evict verifiedSymbols (5MB list)", () => {
  beforeEach(() => {
    resetCollectCache();
  });

  it("4-repro: 500 distinct search queries evict the 1-hour 'verified' list from collect.ts cache, forcing re-download", async () => {
    let verifiedFetches = 0;
    const mintA = Keypair.generate().publicKey.toBase58();
    const mintB = Keypair.generate().publicKey.toBase58();

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/tag?query=verified")) {
        verifiedFetches++;
        return new Response(JSON.stringify([{ id: mintB, symbol: "SOL", name: "Solana", usdPrice: 150 }]), { status: 200 });
      }
      if (url.includes("/tokens/v2/search")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("api.dexscreener.com")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      // mainnet RPC getMultipleAccounts
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
    });

    const unverifiedToken = {
      id: mintA, symbol: "FAKE", name: "Fake", icon: null, decimals: 6,
      holderCount: 100, isVerified: false, firstPoolMs: null, usdPrice: 1, topHoldersPct: 10,
    };

    // 1. Prime the 1-hour 'verified' list cache
    await collectFacts([mintA], mockFetch, [unverifiedToken]);
    expect(verifiedFetches).toBe(1);

    // 2. Attacker sends 501 distinct search queries -> evicts 'verified' (FIFO CACHE_MAX = 500)
    for (let i = 0; i < 501; i++) {
      await jupSearch(`spam${i}`, mockFetch, `198.51.${i >> 8}.${i & 255}`).catch(() => {}); // most are over the minute's words: they push nothing out either
    }

    // 3. Another token check now misses the 1-hour 'verified' cache and re-downloads the entire 5MB verified list!
    await collectFacts([mintA], mockFetch, [unverifiedToken]);
    expect(verifiedFetches).toBe(1);
  });

  it("4-control: fewer than 500 queries keep the 1-hour 'verified' list cached (1 fetch total)", async () => {
    let verifiedFetches = 0;
    const mintA = Keypair.generate().publicKey.toBase58();
    const mintB = Keypair.generate().publicKey.toBase58();

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/tag?query=verified")) {
        verifiedFetches++;
        return new Response(JSON.stringify([{ id: mintB, symbol: "SOL", name: "Solana", usdPrice: 150 }]), { status: 200 });
      }
      if (url.includes("/tokens/v2/search")) return new Response(JSON.stringify([]), { status: 200 });
      if (url.includes("api.dexscreener.com")) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
    });

    const unverifiedToken = {
      id: mintA, symbol: "FAKE", name: "Fake", icon: null, decimals: 6,
      holderCount: 100, isVerified: false, firstPoolMs: null, usdPrice: 1, topHoldersPct: 10,
    };

    await collectFacts([mintA], mockFetch, [unverifiedToken]);
    for (let i = 0; i < 10; i++) await jupSearch(`normal${i}`, mockFetch);
    await collectFacts([mintA], mockFetch, [unverifiedToken]);
    expect(verifiedFetches).toBe(1);
  });
});
