// @vitest-environment node
/**
 * Repro + Control for Idea #11:
 * `lib/live/server.ts` `makeRoom` (`server.ts:87-95`) & `PoolSource.release`:
 *  - Repro A (disconnect/unsubscribe DoS): A single attacker subscribes to `maxPools` mints and
 *    immediately closes their WebSocket (or subscribes to `[]`). `whoOf.delete(client)` removes
 *    them from `whoOf`, while all `maxPools` watches remain in `PoolSource.watches` until `idleMs`
 *    (default 5 min!). When an honest visitor arrives, `pool.full()` is true, `makeRoom` iterates
 *    `whoOf` (which only has the honest visitor), finds nobody to evict, and refuses the honest
 *    visitor's mint (`server.hub.hasKey(honestMint) === false`)!
 *  - Repro B (stale `c.keys` over-eviction): `pool.release(m)` removes `m` from `PoolSource`
 *    watches, NOT from the holder's `c.keys`. So when User A holds 3 mints (out of `maxPools = 4`)
 *    and User B subscribes to 3 new mints, `makeRoom` keeps seeing User A's `mints.size === 3`
 *    even after evicting 2 of User A's mints (leaving User A with only 1 watch vs User B's 2!),
 *    evicting User A's LAST remaining mint down to 0!
 */
import { describe, expect, it } from "vitest";
import WebSocket from "ws";
import { Keypair, type Connection } from "@solana/web3.js";
import { startLiveServer } from "@/lib/live/server";
import { PoolSource } from "@/lib/live/sources/pool";

function connect(port: number, headers?: Record<string, string>): Promise<{ ws: WebSocket; msgs: () => string[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers });
    const list: string[] = [];
    ws.on("message", (d) => list.push(d.toString()));
    ws.once("open", () => resolve({ ws, msgs: () => list }));
    ws.once("error", reject);
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const fakeConn = {
  onSlotChange: () => 1,
  removeSlotChangeListener: async () => {},
  onAccountChange: () => 1,
  removeAccountChangeListener: async () => {},
  getAccountInfo: async () => null,
} as unknown as Connection;

describe("aw2-05: live server makeRoom fails to evict abandoned pools after disconnect", () => {
  it("control: while hoarder stays connected holding all maxPools mints, makeRoom evicts one so an honest user gets live prices", async () => {
    const MAX_POOLS = 6;
    const server = await startLiveServer({
      port: 0, host: "127.0.0.1",
      sources: { BTC: ["coinbase"], ETH: ["coinbase"], SOL: ["coinbase"] },
      startSources: () => () => {},
      makePool: (hub) => new PoolSource({
        hub, conn: fakeConn, maxPools: MAX_POOLS, idleMs: 300_000,
        solUsdE6: () => 150_000_000n,
        resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "pumpswap" }),
      }),
    });
    try {
      const junk = Array.from({ length: MAX_POOLS }, () => `mint:${Keypair.generate().publicKey.toBase58()}`);
      const hoarder = await connect(server.port, { "x-forwarded-for": "198.51.100.10" });
      hoarder.ws.send(JSON.stringify({ t: "sub", k: junk }));
      await wait(120);

      const honestMint = `mint:${Keypair.generate().publicKey.toBase58()}`;
      const victim = await connect(server.port, { "x-forwarded-for": "203.0.113.99" });
      victim.ws.send(JSON.stringify({ t: "sub", k: [honestMint] }));
      await wait(120);

      expect(server.hub.hasKey(honestMint)).toBe(true);
      hoarder.ws.close(); victim.ws.close();
    } finally { await server.close(); }
  });

  it("repro A: hoarder subscribes to maxPools mints then disconnects -> abandoned watches fill maxPools and makeRoom cannot evict any, locking out honest users", async () => {
    const MAX_POOLS = 6;
    const server = await startLiveServer({
      port: 0, host: "127.0.0.1",
      sources: { BTC: ["coinbase"], ETH: ["coinbase"], SOL: ["coinbase"] },
      startSources: () => () => {},
      makePool: (hub) => new PoolSource({
        hub, conn: fakeConn, maxPools: MAX_POOLS, idleMs: 300_000,
        solUsdE6: () => 150_000_000n,
        resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "pumpswap" }),
      }),
    });
    try {
      const junk = Array.from({ length: MAX_POOLS }, () => `mint:${Keypair.generate().publicKey.toBase58()}`);
      const hoarder = await connect(server.port, { "x-forwarded-for": "198.51.100.10" });
      hoarder.ws.send(JSON.stringify({ t: "sub", k: junk }));
      await wait(120);
      // Hoarder immediately closes its socket (or unsubscribes with k: [])
      hoarder.ws.close();
      await wait(80);

      const honestMint = `mint:${Keypair.generate().publicKey.toBase58()}`;
      const victim = await connect(server.port, { "x-forwarded-for": "203.0.113.99" });
      victim.ws.send(JSON.stringify({ t: "sub", k: [honestMint] }));
      await wait(120);

      const has = server.hub.hasKey(honestMint);
      victim.ws.close();
      // Expected: an unwatched abandoned pool must be evicted so the live honest user gets their price!
      expect(has).toBe(true);
    } finally { await server.close(); }
  });

  it("repro B: makeRoom counts already-evicted mints in c.keys, allowing a newcomer with 3 mints to wipe out an existing user's LAST remaining watch", async () => {
    const MAX_POOLS = 4;
    const server = await startLiveServer({
      port: 0, host: "127.0.0.1",
      sources: { BTC: ["coinbase"], ETH: ["coinbase"], SOL: ["coinbase"] },
      startSources: () => () => {},
      makePool: (hub) => new PoolSource({
        hub, conn: fakeConn, maxPools: MAX_POOLS, idleMs: 300_000,
        solUsdE6: () => 150_000_000n,
        resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "pumpswap" }),
      }),
    });
    try {
      const aliceMints = Array.from({ length: 4 }, () => `mint:${Keypair.generate().publicKey.toBase58()}`);
      const alice = await connect(server.port, { "x-forwarded-for": "198.51.100.1" });
      alice.ws.send(JSON.stringify({ t: "sub", k: aliceMints }));
      await wait(120);

      // Bob arrives and asks for 3 mints. Fair share of 4 slots between 2 users is 2 each (alice >= bob + 2 stops once alice has 2 and bob has 2).
      // Because alice's c.keys still lists all 4 mints even after 2 are released, makeRoom sees alice=4 >= bob=2+2 and evicts alice's 3rd mint!
      const bobMints = Array.from({ length: 3 }, () => `mint:${Keypair.generate().publicKey.toBase58()}`);
      const bob = await connect(server.port, { "x-forwarded-for": "203.0.113.2" });
      bob.ws.send(JSON.stringify({ t: "sub", k: bobMints }));
      await wait(120);

      const aliceLeft = aliceMints.filter((m) => server.hub.hasKey(m)).length;
      alice.ws.close(); bob.ws.close();
      // Fair share: Alice should keep at least 2 of 4 slots (not be pushed down to 1 while Bob takes 3!)
      expect(aliceLeft).toBeGreaterThanOrEqual(2);
    } finally { await server.close(); }
  });
});
