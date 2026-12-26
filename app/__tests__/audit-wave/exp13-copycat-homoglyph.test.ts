import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair } from "@solana/web3.js";
import { collectFacts, resetCollectCache } from "@/lib/feeds/collect";

describe("Idea #3: Homoglyph & invisible/separator bypass of isCopycat and plain() in collect.ts", () => {
  beforeEach(() => {
    resetCollectCache();
  });

  it("3a-repro: Armenian 'Օ' (U+0555) in 'SՕL' bypasses LOOKALIKE and isCopycat against verified 'SOL'", async () => {
    const solMint = Keypair.generate().publicKey.toBase58();
    const fakeMint = Keypair.generate().publicKey.toBase58();

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/tag?query=verified")) {
        return new Response(JSON.stringify([{ id: solMint, symbol: "SOL", name: "Solana", usdPrice: 150 }]), { status: 200 });
      }
      if (url.includes("api.dexscreener.com")) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
    });

    // Visually identical "SՕL" (Armenian Capital Letter Oh U+0555)
    const [facts] = await collectFacts([fakeMint], mockFetch, [{
      id: fakeMint, symbol: "S\u0555L", name: "S\u0555Lana", icon: null, decimals: 9,
      holderCount: 500, isVerified: false, firstPoolMs: null, usdPrice: 150, topHoldersPct: 5,
    }]);

    // Expected: visually identical "SՕL" is flagged as copycat=true
    expect(facts!.copycat).toBe(true);
  });

  it("3b-repro: digit-1 lookalike 'SO1' and line separator U+2028 bypass isCopycat / plain()", async () => {
    const solMint = Keypair.generate().publicKey.toBase58();
    const fakeMint = Keypair.generate().publicKey.toBase58();

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/tag?query=verified")) {
        return new Response(JSON.stringify([{ id: solMint, symbol: "SOL", name: "Solana", usdPrice: 150 }]), { status: 200 });
      }
      if (url.includes("api.dexscreener.com")) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
    });

    const [facts] = await collectFacts([fakeMint], mockFetch, [{
      id: fakeMint, symbol: "SOL\u2028FAKE", name: "Sol\u2028ana", icon: null, decimals: 9,
      holderCount: 500, isVerified: false, firstPoolMs: null, usdPrice: 150, topHoldersPct: 5,
    }]);

    // Expected: plain() strips U+2028 line separator from symbol/name
    expect(facts!.symbol).not.toContain("\u2028");
  });

  it("3-control: Cyrillic 'О' (U+041E) in 'SОL' IS caught as copycat=true", async () => {
    const solMint = Keypair.generate().publicKey.toBase58();
    const fakeMint = Keypair.generate().publicKey.toBase58();

    const mockFetch: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/tag?query=verified")) {
        return new Response(JSON.stringify([{ id: solMint, symbol: "SOL", name: "Solana", usdPrice: 150 }]), { status: 200 });
      }
      if (url.includes("api.dexscreener.com")) return new Response(JSON.stringify([]), { status: 200 });
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value: [null] } }), { status: 200 });
    });

    const [facts] = await collectFacts([fakeMint], mockFetch, [{
      id: fakeMint, symbol: "S\u041eL", name: "Solana", icon: null, decimals: 9,
      holderCount: 500, isVerified: false, firstPoolMs: null, usdPrice: 150, topHoldersPct: 5,
    }]);

    expect(facts!.copycat).toBe(true);
  });
});
