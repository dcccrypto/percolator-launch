// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { WSOL_MINT } from "@percolatorct/sdk";
import { PoolSource, POOL_SRC } from "@/lib/live/sources/pool";
import { PriceHub } from "@/lib/live/hub";

const RAYDIUM_CLMM = new PublicKey("CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK");

function clmmBuf(mint0: PublicKey, mint1: PublicKey, dec0: number, dec1: number, sqrtPriceX64: bigint): Buffer {
  const buf = Buffer.alloc(400);
  mint0.toBuffer().copy(buf, 73);
  mint1.toBuffer().copy(buf, 105);
  buf[233] = dec0;
  buf[234] = dec1;
  buf.writeBigUInt64LE(1_000_000n, 237); // liquidity > 0
  buf.writeBigUInt64LE(sqrtPriceX64 & ((1n << 64n) - 1n), 253);
  buf.writeBigUInt64LE(sqrtPriceX64 >> 64n, 261);
  return buf;
}

describe("aw3-04: PoolSource WSOL-quoted token stays frozen when SOL/USD moves without a pool swap", () => {
  it("repro: when SOL/USD moves +20% on a quiet WSOL-quoted pool, hub keeps marking it live at the old USD price", async () => {
    const hub = new PriceHub();
    hub.setOrder("SOL", ["coinbase"]);
    hub.update("SOL", "coinbase", 100);
    const mint = Keypair.generate().publicKey;
    const poolPk = Keypair.generate().publicKey;
    const buf = clmmBuf(mint, WSOL_MINT, 6, 9, 1n << 64n); // 0.001 SOL per token -> $0.10 at SOL=$100
    let slotCb: (() => void) | null = null;
    const conn = {
      onSlotChange: vi.fn((cb: () => void) => { slotCb = cb; return 1; }),
      removeSlotChangeListener: vi.fn(async () => {}),
      onAccountChange: vi.fn(() => 2),
      removeAccountChangeListener: vi.fn(async () => {}),
      getAccountInfo: vi.fn(async () => ({ data: buf, owner: RAYDIUM_CLMM, lamports: 1, executable: false })),
    } as unknown as Connection;

    const src = new PoolSource({
      hub, conn,
      solUsdE6: () => { const c = hub.current("SOL"); return c ? BigInt(Math.round(c.price * 1e6)) : undefined; },
      resolve: async () => ({ pool: poolPk.toBase58(), dex: "raydium-clmm" }),
      coalesceMs: 10,
    });
    src.start();
    src.ensure(`mint:${mint.toBase58()}`);
    await new Promise((r) => setTimeout(r, 40));
    expect(hub.current(`mint:${mint.toBase58()}`)?.price).toBeCloseTo(0.10, 6);

    // SOL jumps 20% to $120; Solana slots keep ticking so POOL_SRC stays alive, no swap on this pool
    hub.update("SOL", "coinbase", 120);
    slotCb?.();
    await new Promise((r) => setTimeout(r, 100));
    const cur = hub.current(`mint:${mint.toBase58()}`);
    await src.stop();

    expect(cur).not.toBeNull();
    // Expected: price reflects SOL=$120 ($0.12), not frozen $0.10!
    expect(cur!.price).toBeCloseTo(0.12, 4);
    // from the bytes that were here: one read in all, and none of it is done again while SOL stands still
    expect(conn.getAccountInfo).toHaveBeenCalledTimes(1);
  });
  it("a SOL that moves by less than one part in 10,000 wakes nobody; many small steps add up", async () => {
    const hub = new PriceHub(), mint = Keypair.generate().publicKey, buf = clmmBuf(mint, WSOL_MINT, 6, 9, 1n << 64n); let slotCb: (() => void) | null = null, sol = 100_000_000n;
    const conn = { onSlotChange: vi.fn((cb: () => void) => { slotCb = cb; return 1; }), removeSlotChangeListener: vi.fn(async () => {}), onAccountChange: vi.fn(() => 2), removeAccountChangeListener: vi.fn(async () => {}), getAccountInfo: vi.fn(async () => ({ data: buf, owner: RAYDIUM_CLMM, lamports: 1, executable: false })) } as unknown as Connection;
    const src = new PoolSource({ hub, conn, solUsdE6: () => sol, resolve: async () => ({ pool: Keypair.generate().publicKey.toBase58(), dex: "raydium-clmm" }), coalesceMs: 5 });
    src.start(); src.ensure(`mint:${mint.toBase58()}`); await new Promise((r) => setTimeout(r, 40)); const first = src.stats.updates;
    for (let i = 0; i < 2; i++) { sol += 4_000n; slotCb!(); await new Promise((r) => setTimeout(r, 20)); }
    expect(src.stats.updates).toBe(first);
    sol += 4_000n; slotCb!(); await new Promise((r) => setTimeout(r, 20)); expect(src.stats.updates).toBe(first + 1); await src.stop();
  });

  it("control: when a pool account change fires after SOL moves +20%, PoolSource reprices to $0.12", async () => {
    const hub = new PriceHub();
    hub.setOrder("SOL", ["coinbase"]);
    hub.update("SOL", "coinbase", 100);
    const mint = Keypair.generate().publicKey;
    const poolPk = Keypair.generate().publicKey;
    const buf = clmmBuf(mint, WSOL_MINT, 6, 9, 1n << 64n);
    let acctCb: ((a: any) => void) | null = null;
    const conn = {
      onSlotChange: vi.fn(() => 1),
      removeSlotChangeListener: vi.fn(async () => {}),
      onAccountChange: vi.fn((_pk: PublicKey, cb: (a: any) => void) => { acctCb = cb; return 2; }),
      removeAccountChangeListener: vi.fn(async () => {}),
      getAccountInfo: vi.fn(async () => ({ data: buf, owner: RAYDIUM_CLMM, lamports: 1, executable: false })),
    } as unknown as Connection;

    const src = new PoolSource({
      hub, conn,
      solUsdE6: () => { const c = hub.current("SOL"); return c ? BigInt(Math.round(c.price * 1e6)) : undefined; },
      resolve: async () => ({ pool: poolPk.toBase58(), dex: "raydium-clmm" }),
      coalesceMs: 10,
    });
    src.start();
    src.ensure(`mint:${mint.toBase58()}`);
    await new Promise((r) => setTimeout(r, 40));
    expect(hub.current(`mint:${mint.toBase58()}`)?.price).toBeCloseTo(0.10, 6);

    hub.update("SOL", "coinbase", 120);
    acctCb?.({ data: buf, owner: RAYDIUM_CLMM, lamports: 1, executable: false });
    await new Promise((r) => setTimeout(r, 50));
    const cur = hub.current(`mint:${mint.toBase58()}`);
    await src.stop();

    expect(cur!.price).toBeCloseTo(0.12, 4);
  });
});
