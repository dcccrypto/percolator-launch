// @vitest-environment node
// aw2-app-crowd-1225-19: a pool that is still being found when the server stops takes no place and no listener.
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { PriceHub } from "@/lib/live/hub";
import { PoolSource } from "@/lib/live/sources/pool";
import { mintKey } from "@/lib/live/protocol";

describe("PoolSource.stop", () => {
  it("25-control: PoolSource.stop() cleans up all already-opened pool watches and account listeners", async () => {
    const hub = new PriceHub();
    let activeListeners = 0;
    const conn = {
      onSlotChange: () => 1,
      removeSlotChangeListener: async () => {},
      onAccountChange: () => ++activeListeners,
      removeAccountChangeListener: async () => {
        activeListeners--;
      },
      getAccountInfo: async () => ({ data: Buffer.alloc(637), owner: PublicKey.default, lamports: 1, executable: false }),
    } as unknown as Connection;
    const ps = new PoolSource({
      hub,
      conn,
      solUsdE6: () => 150_000_000n,
      resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "raydium-cpmm" }),
    });
    ps.start();
    ps.ensure(mintKey(Keypair.generate().publicKey.toBase58()));
    await new Promise((r) => setTimeout(r, 40));
    expect(ps.size()).toBe(1);
    await ps.stop();
    expect(ps.size()).toBe(0);
    expect(activeListeners).toBe(0);
  });

  it("25-repro: PoolSource.stop() called while open() awaits slow resolve() leaks watch + onAccountChange listener forever", async () => {
    const hub = new PriceHub();
    let activeListeners = 0;
    let releaseResolve!: (v: { pool: string; dex: "raydium-cpmm" }) => void;
    const conn = {
      onSlotChange: () => 1,
      removeSlotChangeListener: async () => {},
      onAccountChange: () => ++activeListeners,
      removeAccountChangeListener: async () => {
        activeListeners--;
      },
      getAccountInfo: async () => ({ data: Buffer.alloc(637), owner: PublicKey.default, lamports: 1, executable: false }),
    } as unknown as Connection;
    const ps = new PoolSource({
      hub,
      conn,
      solUsdE6: () => 150_000_000n,
      resolve: () => new Promise((r) => { releaseResolve = r; }),
    });
    ps.start();
    ps.ensure(mintKey(Keypair.generate().publicKey.toBase58()));
    await ps.stop(); // server stops while resolve() is still in flight!

    // Slow resolve() finishes after stop()
    releaseResolve({ pool: Keypair.generate().publicKey.toBase58(), dex: "raydium-cpmm" });
    await new Promise((r) => setTimeout(r, 40));

    // EXPECTED: stopped PoolSource ignores late resolve(), size() stays 0 and activeListeners stays 0!
    // ACTUAL: open() inserts watch into this.watches and registers onAccountChange on a stopped PoolSource!
    expect(ps.size()).toBe(0);
    expect(activeListeners).toBe(0);
  });
});
