// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { PriceHub } from "@/lib/live/hub";

// the price math is the feed's own (tested elsewhere); here the bytes are a price: first 8 bytes, little endian, in e6
vi.mock("@/lib/priceStore/dexPoolReader", () => ({
  priceFromAccounts: async (_c: unknown, e: { poolAddress: string }, _d: unknown, _s: unknown, read: (pk: PublicKey) => Promise<{ data: Buffer } | null>) => {
    const a = await read(new PublicKey(e.poolAddress));
    return a ? { priceE6: a.data.readBigUInt64LE(0), source: "x" } : { priceE6: 0n, source: "x", skipped: true };
  },
}));
const { PoolSource } = await import("@/lib/live/sources/pool");

const POOL = "So11111111111111111111111111111111111111112";
const bytes = (e6: number) => { const b = Buffer.alloc(16); b.writeBigUInt64LE(BigInt(e6), 0); return b; };
const fakeConn = () => {
  const subs = new Map<number, { pk: string; cb: (a: { data: Buffer }) => void }>(); let id = 0, slot: (() => void) | null = null; const reads: string[] = []; let current = bytes(1_000_000);
  return {
    subs, reads, set: (e6: number) => { current = bytes(e6); }, slot: () => slot?.(), push: (e6: number) => { for (const s of subs.values()) s.cb({ data: bytes(e6) }); },
    conn: {
      getAccountInfo: async (pk: PublicKey) => { reads.push(pk.toBase58()); return { data: current, owner: pk }; },
      onAccountChange: (pk: PublicKey, cb: (a: { data: Buffer }) => void) => { subs.set(++id, { pk: pk.toBase58(), cb }); return id; },
      removeAccountChangeListener: async (i: number) => { subs.delete(i); },
      onSlotChange: (cb: () => void) => { slot = cb; return 1; }, removeSlotChangeListener: async () => {},
    } as any,
  };
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const make = (f: ReturnType<typeof fakeConn>, o: Record<string, unknown> = {}) => {
  const hub = new PriceHub(); const src = new PoolSource({ hub, conn: f.conn, solUsdE6: () => 1n, resolve: async () => ({ pool: POOL, dex: "pumpswap" }), coalesceMs: 10, ...o }); src.start(); return { hub, src };
};

describe("PoolSource", () => {
  it("prices from the pool's account changes: one read to start, then none per change", async () => {
    const f = fakeConn(); const { hub, src } = make(f); src.ensure("mint:abc"); await sleep(50);
    expect(hub.current("mint:abc")?.price).toBe(1); expect(f.reads).toHaveLength(1);
    f.push(1_250_000); await sleep(60);
    expect(hub.current("mint:abc")?.price).toBe(1.25); expect(f.reads).toHaveLength(1);
    f.push(1_300_000); f.push(1_350_000); await sleep(60); expect(hub.current("mint:abc")?.price).toBe(1.35); // a burst is one pricing
    await src.stop();
  });
  it("is alive while the RPC's slots arrive, and silent after a gap longer than 2 s; after the gap everything is read again before it is trusted", async () => {
    const f = fakeConn(); const { hub, src } = make(f); src.ensure("mint:abc"); await sleep(50);
    f.slot(); expect(hub.aliveAge("mint:abc")).toBeLessThan(50);
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 3_000);
    f.set(2_000_000); f.slot(); vi.useRealTimers(); await sleep(60); // the change during the gap was never notified
    expect(f.reads.length).toBeGreaterThanOrEqual(2); expect(hub.current("mint:abc")?.price).toBe(2);
    await src.stop();
  });
  it("drops pools nobody asked for, keeps the wanted ones, and never exceeds its limit", async () => {
    const f = fakeConn(); const { src } = make(f, { idleMs: 20, maxPools: 1 });
    src.ensure("mint:one"); await sleep(40); src.ensure("mint:two"); await sleep(40); expect(src.size()).toBe(1);
    await sleep(40); src.sweep(new Set(["mint:one"])); await sleep(20); expect(src.size()).toBe(1); expect(f.subs.size).toBe(1);
    await sleep(40); src.sweep(new Set()); await sleep(20); expect(src.size()).toBe(0); expect(f.subs.size).toBe(0);
  });
  it("a token with no supported pool is not priced and nothing is published", async () => {
    const f = fakeConn(); const hub = new PriceHub(); const src = new PoolSource({ hub, conn: f.conn, solUsdE6: () => 1n, resolve: async () => null }); src.start();
    src.ensure("mint:none"); await sleep(30); expect(src.size()).toBe(0); expect(hub.current("mint:none")).toBeNull(); await src.stop();
  });
});
