// @vitest-environment node
// aw2-app-crowd-1225-02: two addresses that watch each other's tokens cannot keep every price place.
import { describe, it, expect, afterEach } from "vitest";
import { WebSocket } from "ws";
import { Keypair, type Connection } from "@solana/web3.js";
import { startLiveServer, type LiveServer } from "@/lib/live/server";
import { PoolSource } from "@/lib/live/sources/pool";
import { mintKey } from "@/lib/live/protocol";

function makeMockPoolConn(): Connection {
  return {
    onSlotChange: () => 1,
    removeSlotChangeListener: async () => {},
    onAccountChange: () => 1,
    removeAccountChangeListener: async () => {},
    getAccountInfo: async () => null,
  } as unknown as Connection;
}

async function openClient(port: number, ip: string): Promise<{ ws: WebSocket; msgs: string[] }> {
  const msgs: string[] = [];
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { "x-forwarded-for": ip } });
  ws.on("message", (d) => msgs.push(d.toString()));
  await new Promise<void>((res, rej) => {
    ws.once("open", () => res());
    ws.once("error", rej);
  });
  return { ws, msgs };
}

async function waitFor(pred: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("aw2-crowd-02: Two collaborating IPs permanently pin all 40 live pool slots (makeRoom refuses eviction when holders.size === 2)", () => {
  let srv: LiveServer | null = null;
  const openSockets: WebSocket[] = [];

  afterEach(async () => {
    for (const s of openSockets.splice(0)) s.terminate();
    await srv?.close();
    srv = null;
  });

  it("control: a single hostile IP hoarding all 40 pool slots IS evicted when an honest visitor asks for 1 market", async () => {
    const mints = Array.from({ length: 40 }, () => Keypair.generate().publicKey.toBase58());
    const honestMint = Keypair.generate().publicKey.toBase58();
    const poolAddr = Keypair.generate().publicKey.toBase58();

    let poolSrc!: PoolSource;
    srv = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { SOL: ["mock"] },
      startSources: () => () => {},
      makePool: (hub) => {
        // Default maxPools = 40 (exact production cap); use 20+20 via 2 IPs vs 1 IP with 20 slots
        poolSrc = new PoolSource({
          hub,
          conn: makeMockPoolConn(),
          solUsdE6: () => 150_000_000n,
          maxPools: 20, // 1 IP's newMints limit is 20/min, so 1 IP can fill all 20 slots in 1 burst
          resolve: async () => ({ pool: poolAddr, dex: "raydium-cpmm" }),
        });
        return poolSrc;
      },
    });

    const a1 = await openClient(srv.port, "203.0.113.10");
    openSockets.push(a1.ws);
    a1.ws.send(JSON.stringify({ t: "sub", k: mints.slice(0, 20).map((m) => mintKey(m)) }));
    await waitFor(() => poolSrc.size() === 20);
    expect(poolSrc.size()).toBe(20);

    // Honest visitor on a distinct IP asks for 1 honest market -> single hoarder is evicted!
    const honest = await openClient(srv.port, "198.51.100.50");
    openSockets.push(honest.ws);
    honest.ws.send(JSON.stringify({ t: "sub", k: [mintKey(honestMint)] }));
    await waitFor(() => srv!.hub.hasKey(mintKey(honestMint)));

    expect(srv.hub.hasKey(mintKey(honestMint))).toBe(true);
    expect(honest.msgs.some((m) => m.includes("no source"))).toBe(false);
  });

  it("repro: 2 hostile IPs (4 sockets) sharing all 40 default production pool slots permanently block EVERY honest visitor from getting live pool prices", async () => {
    const mints = Array.from({ length: 40 }, () => Keypair.generate().publicKey.toBase58());
    const honestMint = Keypair.generate().publicKey.toBase58();
    const poolAddr = Keypair.generate().publicKey.toBase58();

    let poolSrc!: PoolSource;
    srv = await startLiveServer({
      port: 0,
      host: "127.0.0.1",
      sources: { SOL: ["mock"] },
      startSources: () => () => {},
      makePool: (hub) => {
        // Real default maxPools = 40!
        poolSrc = new PoolSource({
          hub,
          conn: makeMockPoolConn(),
          solUsdE6: () => 150_000_000n,
          resolve: async () => ({ pool: poolAddr, dex: "raydium-cpmm" }),
        });
        return poolSrc;
      },
    });

    // IP-A fills slots 0..19 (20 newMints allowed/min); IP-B fills slots 20..39 (20 newMints allowed/min)
    const a1 = await openClient(srv.port, "203.0.113.10");
    const b1 = await openClient(srv.port, "203.0.113.11");
    openSockets.push(a1.ws, b1.ws);

    a1.ws.send(JSON.stringify({ t: "sub", k: mints.slice(0, 20).map((m) => mintKey(m)) }));
    b1.ws.send(JSON.stringify({ t: "sub", k: mints.slice(20, 40).map((m) => mintKey(m)) }));
    await waitFor(() => poolSrc.size() === 40);
    expect(poolSrc.size()).toBe(40);

    // Now IP-A socket 2 subscribes to 20..39 and IP-B socket 2 subscribes to 0..19
    // Because pool.knows(k) is already true, this consumes ZERO newMints quota!
    const a2 = await openClient(srv.port, "203.0.113.10");
    const b2 = await openClient(srv.port, "203.0.113.11");
    openSockets.push(a2.ws, b2.ws);

    a2.ws.send(JSON.stringify({ t: "sub", k: mints.slice(20, 40).map((m) => mintKey(m)) }));
    b2.ws.send(JSON.stringify({ t: "sub", k: mints.slice(0, 20).map((m) => mintKey(m)) }));
    await new Promise((r) => setTimeout(r, 100));

    // Every one of the 40 slots now has holders.size === 2 (IP-A and IP-B).
    // Honest visitor IP-C arrives wanting 1 market (mine=0 vs hoarders' 40 each):
    const honest = await openClient(srv.port, "198.51.100.77");
    openSockets.push(honest.ws);
    honest.ws.send(JSON.stringify({ t: "sub", k: [mintKey(honestMint)] }));
    await waitFor(() => honest.msgs.some((m) => m.includes("no source") || m.includes("hb")));

    // EXPECTED: makeRoom evicts 1 of the 40 hoarded slots so honest visitor gets live prices.
    // ACTUAL: makeRoom skips every slot because holders.get(m).size === 2 !== 1 -> "no source"!
    expect(srv.hub.hasKey(mintKey(honestMint))).toBe(true);
    expect(honest.msgs.some((m) => m.includes("no source"))).toBe(false);
  });
});
