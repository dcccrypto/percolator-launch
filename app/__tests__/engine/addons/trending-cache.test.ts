// @vitest-environment node
/** A visitor's search text shares a cache key with the server's own list of today's most traded tokens. */
import { expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { jupSearch, jupTrending } from "@/lib/feeds/collect";
it("INVARIANT: what a visitor searches for never becomes the list of most traded tokens", async () => {
  const theirs = Keypair.generate().publicKey.toBase58(), real = Keypair.generate().publicKey.toBase58(), row = (id: string) => ({ id, symbol: "X", name: "X", decimals: 6 });
  const f = (async (u: string) => new Response(JSON.stringify(String(u).includes("toptrending") ? [row(real)] : [row(theirs)]))) as unknown as typeof fetch;
  await jupSearch("trending", f);
  expect((await jupTrending(f)).map((t) => t.id)).toEqual([real]);
});
