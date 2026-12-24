// @vitest-environment node
/** The Lean app's pure helpers: market names, the /api/markets answer on a Lean build, the money formatter. */
import { describe, it, expect, afterEach } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { marketName } from "@/lib/engine/addons/views/read";
import { leanMarketsResponse } from "@/lib/engine/lean-markets-api";

const A = new PublicKey("8d6EF81hf4kUx8YrhcEzippjza1FC8rzhw2jZBA8jL8e"), B = new PublicKey("74ou7eNpgQKVnsZn4a1yJNUbeV2Wf8QMxYUpU5DHqNLz"), C = new PublicKey("Hhc999RxsLKQnbraeUvtjKsDwgy8TPQ7jyXKU4Q8qPK3");

describe("marketName", () => {
  it("one market on an asset: the plain perp name", () => {
    const all = [{ asset: "BTC" }, { asset: "ETH" }];
    expect(marketName({ address: C, label: "Market Hhc9…PK3", asset: "ETH" }, all)).toBe("ETH-PERP");
  });
  it("several markets on one asset: the perp name plus a short address, so two rows never read the same", () => {
    const all = [{ asset: "BTC" }, { asset: "BTC" }];
    expect(marketName({ address: A, label: "x", asset: "BTC" }, all)).toBe("BTC-PERP · 8d6E");
    expect(marketName({ address: B, label: "x", asset: "BTC" }, all)).toBe("BTC-PERP · 74ou");
  });
  it("unknown feed: the reader's label", () => {
    expect(marketName({ address: A, label: "Market 8d6E…jL8e", asset: null }, [])).toBe("Market 8d6E…jL8e");
  });
});

describe("leanMarketsResponse (/api/markets on a Lean build)", () => {
  const prev = process.env.NEXT_PUBLIC_LEAN_INDEXER_URL;
  afterEach(() => { process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = prev; });
  it("passes the indexer's rows through with 200", async () => {
    process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "https://idx.example/";
    let asked = "";
    const r = await leanMarketsResponse((async (u: string) => { asked = u; return new Response(JSON.stringify({ markets: [{ slab_address: "x" }] }), { status: 200 }); }) as unknown as typeof fetch);
    expect(asked).toBe("https://idx.example/lean/markets?limit=500");
    expect(r).toEqual({ status: 200, body: { engine: "lean", markets: [{ slab_address: "x" }] } });
  });
  it("an unreachable or failing indexer is an empty list marked unavailable, never a 5xx", async () => {
    process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "https://idx.example";
    for (const f of [async () => new Response("bad", { status: 502 }), async () => { throw new Error("down"); }]) {
      const r = await leanMarketsResponse(f as unknown as typeof fetch);
      expect(r).toEqual({ status: 200, body: { engine: "lean", markets: [], unavailable: true } });
    }
  });
  it("no indexer configured: empty, unavailable", async () => {
    process.env.NEXT_PUBLIC_LEAN_INDEXER_URL = "";
    expect((await leanMarketsResponse()).body).toEqual({ engine: "lean", markets: [], unavailable: true });
  });
});
