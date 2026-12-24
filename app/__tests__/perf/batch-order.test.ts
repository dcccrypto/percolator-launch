/** The shared page file answers a batched read only when the page asks for exactly the same calls: the chunks must not depend on the order a scan returned. */
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import { cycleConnection } from "@/lib/engine/addons/views/batch";

async function calls(keys: PublicKey[]): Promise<string[][]> {
  const out: string[][] = [];
  const conn = { getMultipleAccountsInfo: async (ks: PublicKey[]) => { out.push(ks.map((k) => k.toBase58())); return ks.map(() => null); } } as unknown as Connection;
  await cycleConnection(conn).prefetch(keys);
  return out;
}

describe("batched account reads", () => {
  it("the same accounts in another order are the same calls, above 100 keys too", async () => {
    const keys = Array.from({ length: 130 }, () => Keypair.generate().publicKey);
    const a = await calls(keys);
    expect(a.map((c) => c.length)).toEqual([100, 30]);
    expect(await calls([...keys].reverse())).toEqual(a);
  });
});
