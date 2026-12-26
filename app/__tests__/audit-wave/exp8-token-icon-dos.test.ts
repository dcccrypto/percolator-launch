import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";

const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]);

describe("Idea #15: /api/lean/token-icon/[mint] unauthenticated miss flood evicts real icons & drains GeckoTerminal quota", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("15-repro: 501 nonexistent valid mints hit GeckoTerminal 501 times AND evict a cached real token icon", async () => {
    const realMint = Keypair.generate().publicKey.toBase58();
    let geckoCalls = 0;
    let realIconFetches = 0;

    vi.doMock("@/lib/feeds/collect", async (orig) => {
      const actual = await orig<typeof import("@/lib/feeds/collect")>();
      return {
        ...actual,
        tokenIconUrl: vi.fn(async (mint: string) => (mint === realMint ? "https://cdn.example.com/real.png" : null)),
      };
    });
    vi.doMock("@/lib/token-image", async (orig) => {
      const actual = await orig<typeof import("@/lib/token-image")>();
      return {
        ...actual,
        fetchImage: vi.fn(async (url: string) => {
          if (url === "https://cdn.example.com/real.png") {
            realIconFetches++;
            return { type: "image/png", body: VALID_PNG };
          }
          return null;
        }),
      };
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.geckoterminal.com")) {
        geckoCalls++;
        return new Response("not found", { status: 404 });
      }
      if (url.includes("api.dexscreener.com")) {
        return new Response(JSON.stringify({ pairs: [] }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }));

    const { GET } = await import("@/app/api/lean/token-icon/[mint]/route");

    // 1. Real token icon is loaded and cached
    const r0 = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/token-icon/${realMint}`), { params: Promise.resolve({ mint: realMint }) });
    expect(r0.status).toBe(200);
    expect(realIconFetches).toBe(1);

    // 2. Attacker floods 501 random valid pubkeys (within middleware's 600/min ICON_RATE_LIMIT_MAX!)
    for (let i = 0; i < 501; i++) {
      const fakeMint = Keypair.generate().publicKey.toBase58();
      const r = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/token-icon/${fakeMint}`), { params: Promise.resolve({ mint: fakeMint }) });
      expect(r.status).toBe(404);
    }

    // 3. Real token icon was EVICTED by 501 null misses, AND 501 GeckoTerminal calls were fired (16x GT's 30/min free quota!)
    const rAfter = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/token-icon/${realMint}`), { params: Promise.resolve({ mint: realMint }) });
    expect(rAfter.status).toBe(200);

    expect(realIconFetches).toBe(1); // FAILS: realIconFetches === 2 (evicted!)
    expect(geckoCalls).toBeLessThanOrEqual(30); // FAILS: geckoCalls === 501!
  });

  it("15-control: repeated requests for a cached real token icon hit cache with 0 GeckoTerminal calls and 1 fetch", async () => {
    const realMint = Keypair.generate().publicKey.toBase58();
    let geckoCalls = 0;
    let realIconFetches = 0;

    vi.doMock("@/lib/feeds/collect", async (orig) => {
      const actual = await orig<typeof import("@/lib/feeds/collect")>();
      return { ...actual, tokenIconUrl: vi.fn(async () => "https://cdn.example.com/real.png") };
    });
    vi.doMock("@/lib/token-image", async (orig) => {
      const actual = await orig<typeof import("@/lib/token-image")>();
      return { ...actual, fetchImage: vi.fn(async () => { realIconFetches++; return { type: "image/png", body: VALID_PNG }; }) };
    });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("api.geckoterminal.com")) geckoCalls++;
      return new Response("not found", { status: 404 });
    }));

    const { GET } = await import("@/app/api/lean/token-icon/[mint]/route");
    for (let i = 0; i < 5; i++) {
      const r = await GET(new NextRequest(`https://devnet.percolator.trade/api/lean/token-icon/${realMint}`), { params: Promise.resolve({ mint: realMint }) });
      expect(r.status).toBe(200);
    }
    expect(realIconFetches).toBe(1);
    expect(geckoCalls).toBe(0);
  });
});
