import { describe, it, expect } from "vitest";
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

describe("Idea #5 & #7: Live price server PoolSource slot exhaustion + XFF bypass", () => {
  it("5-repro: 1 attacker fills all maxPools slots using 3 scale keys per mint (@0/@3/@6) and spoofed X-Forwarded-For, blocking an honest market", async () => {
    const fakeConn = {
      onSlotChange: () => 1,
      removeSlotChangeListener: async () => {},
      onAccountChange: () => 1,
      removeAccountChangeListener: async () => {},
      getAccountInfo: async () => null,
    } as unknown as Connection;

    const MAX_POOLS = 12;
    const server = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { BTC: ["coinbase"], ETH: ["coinbase"], SOL: ["coinbase"] },
      startSources: () => () => {},
      makePool: (hub) => new PoolSource({
        hub,
        conn: fakeConn,
        maxPools: MAX_POOLS,
        solUsdE6: () => 150_000_000n,
        resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "pumpswap" }),
      }),
    });

    try {
      // Only 4 distinct mints x 3 scales ("", "@3", "@6") = 12 keys = 100% of maxPools!
      // And spoofing X-Forwarded-For bypasses per-IP newMints (20/min) for any larger maxPools (e.g. 40).
      const mints = Array.from({ length: 4 }, () => Keypair.generate().publicKey.toBase58());
      const keys = mints.flatMap((m) => [`mint:${m}`, `mint:${m}@3`, `mint:${m}@6`]);

      const attacker = await connect(server.port, { "x-forwarded-for": "198.51.100.10" });
      attacker.ws.send(JSON.stringify({ t: "sub", k: keys }));
      await wait(120);

      // Honest user subscribes to a real token market
      const honestMint = `mint:${Keypair.generate().publicKey.toBase58()}`;
      const victim = await connect(server.port, { "x-forwarded-for": "203.0.113.99" });
      victim.ws.send(JSON.stringify({ t: "sub", k: [honestMint] }));
      await wait(120);

      const victimMsgs = victim.msgs().map((m) => JSON.parse(m));
      const errMsg = victimMsgs.find((m) => m.t === "err");
      attacker.ws.close();
      victim.ws.close();

      // Safe/expected: 1 attacker holding 4 mints (12 scale-duplicated slots) must NOT lock out an honest user's mint!
      expect(server.hub.hasKey(honestMint)).toBe(true);
      expect(errMsg).toBeUndefined();
    } finally {
      await server.close();
    }
  });

  it("5-control: without the hoarder, the honest user's mint is accepted into the hub with no error", async () => {
    const fakeConn = {
      onSlotChange: () => 1,
      removeSlotChangeListener: async () => {},
      onAccountChange: () => 1,
      removeAccountChangeListener: async () => {},
      getAccountInfo: async () => null,
    } as unknown as Connection;

    const server = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { BTC: ["coinbase"], ETH: ["coinbase"], SOL: ["coinbase"] },
      startSources: () => () => {},
      makePool: (hub) => new PoolSource({
        hub,
        conn: fakeConn,
        maxPools: 12,
        solUsdE6: () => 150_000_000n,
        resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "pumpswap" }),
      }),
    });

    try {
      const honestMint = `mint:${Keypair.generate().publicKey.toBase58()}`;
      const victim = await connect(server.port, { "x-forwarded-for": "203.0.113.99" });
      victim.ws.send(JSON.stringify({ t: "sub", k: [honestMint] }));
      await wait(120);

      const victimMsgs = victim.msgs().map((m) => JSON.parse(m));
      const errMsg = victimMsgs.find((m) => m.t === "err");
      victim.ws.close();

      expect(server.hub.hasKey(honestMint)).toBe(true);
      expect(errMsg).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});
