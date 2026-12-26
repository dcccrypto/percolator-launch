// @vitest-environment node
/** ux-speed-1223: a cycle's prefetch reads many accounts in ONE batch; a read with the clock is never put together out of two requests. */
import { describe, it, expect } from "vitest";
import { cycleConnection } from "@/lib/engine/addons/views/batch";
import { Keypair, SYSVAR_CLOCK_PUBKEY, type Connection, type PublicKey } from "@solana/web3.js";
import { rewriteDeployment } from "./helpers/rewrite-chain";

const deployment = rewriteDeployment();

describe("cycleConnection", () => {
  it("a read with the clock is answered from memory only when one request brought all of it, and only once", async () => {
    const asked: string[][] = [];
    // every account of an answer carries the number of the request that brought it
    const stamp = () => ({ data: Buffer.from([asked.length]), owner: deployment.dex, executable: false, lamports: 1, rentEpoch: 0 });
    const node = {
      getMultipleAccountsInfo: async (ks: PublicKey[]) => { asked.push(ks.map((k) => k.toBase58())); return ks.map(stamp); },
      getAccountInfo: async (k: PublicKey) => { asked.push([k.toBase58()]); return stamp(); },
    } as unknown as Connection;
    const c = cycleConnection(node), [a, b, x, y] = [0, 1, 2, 3].map(() => Keypair.generate().publicKey), clock = SYSVAR_CLOCK_PUBKEY;
    const read = async (...ks: PublicKey[]) => (await c.getMultipleAccountsInfo(ks)).map((i) => i!.data[0]);
    await c.prefetch([a, b, clock]);
    expect(await read(a, b, clock)).toEqual([1, 1, 1]);
    expect(asked).toHaveLength(1);
    expect(await read(a, b, clock)).toEqual([2, 2, 2]); // the same read again goes to the node
    expect(asked).toHaveLength(2);
    // two accounts of two requests, then an account and the clock of two requests: never put together
    await c.prefetch([x]); await c.getAccountInfo(y);
    expect(await read(x, y, clock)).toEqual([5, 5, 5]);
    expect(asked.at(-1)).toEqual([x, y, clock].map((k) => k.toBase58()));
    const d = Keypair.generate().publicKey;
    await c.prefetch([d]);
    expect(await read(d, clock)).toEqual([7, 7]);
    expect(asked).toHaveLength(7);
  });
});
