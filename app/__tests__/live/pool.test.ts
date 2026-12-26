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

const M1 = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263", M2 = "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN", M3 = "EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm";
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
    const f = fakeConn(); const { hub, src } = make(f); src.ensure(`mint:${M1}`); await sleep(50);
    expect(hub.current(`mint:${M1}`)?.price).toBe(1); expect(f.reads).toHaveLength(1);
    f.push(1_250_000); await sleep(60);
    expect(hub.current(`mint:${M1}`)?.price).toBe(1.25); expect(f.reads).toHaveLength(1);
    f.push(1_300_000); f.push(1_350_000); await sleep(60); expect(hub.current(`mint:${M1}`)?.price).toBe(1.35); // a burst is one pricing
    await src.stop();
  });
  it("is alive while the RPC's slots arrive, and silent after a gap longer than 2 s; after the gap everything is read again before it is trusted", async () => {
    const f = fakeConn(); const { hub, src } = make(f); src.ensure(`mint:${M1}`); await sleep(50);
    f.slot(); expect(hub.aliveAge(`mint:${M1}`)).toBeLessThan(50);
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 3_000);
    f.set(2_000_000); f.slot(); vi.useRealTimers(); await sleep(60); // the change during the gap was never notified
    expect(f.reads.length).toBeGreaterThanOrEqual(2); expect(hub.current(`mint:${M1}`)?.price).toBe(2);
    await src.stop();
  });
  it("drops pools nobody asked for, keeps the wanted ones, and never exceeds its limit", async () => {
    const f = fakeConn(); const { src } = make(f, { idleMs: 20, maxPools: 1 });
    src.ensure(`mint:${M1}`); await sleep(40); src.ensure(`mint:${M2}`); await sleep(40); expect(src.size()).toBe(1);
    await sleep(40); src.sweep(new Set([`mint:${M1}`])); await sleep(20); expect(src.size()).toBe(1); expect(f.subs.size).toBe(1);
    await sleep(40); src.sweep(new Set()); await sleep(20); expect(src.size()).toBe(0); expect(f.subs.size).toBe(0);
  });
  it("one token is one place and one set of subscriptions, whichever of its units are asked for, and each unit has its own price", async () => {
    const f = fakeConn(); const { hub, src } = make(f, { maxPools: 1, resolve: async () => ({ pool: POOL, dex: "raydium-clmm" }) }); const k = (s = "") => `mint:${M1}${s}`, px = () => [k(), k("@3"), k("@6")].map((x) => hub.current(x)?.price ?? null);
    expect(src.ensure(k("@6"))).toBe(true); await sleep(50); expect(px()).toEqual([null, null, 1_000_000]);
    expect(src.knows(k())).toBe(true); expect(src.ensure(k("@3"))).toBe(true); expect(src.ensure(k())).toBe(true); await sleep(50);
    expect(src.size()).toBe(1); expect(f.subs.size).toBe(1); expect(px()).toEqual([1, 1_000, 1_000_000]); f.push(1_250_000); await sleep(50); expect(px()).toEqual([1.25, 1_250, 1_250_000]);
    expect(src.full()).toBe(true); expect(src.ensure(`mint:${M2}`)).toBe(false);
    await sleep(5); src.sweep(new Set([k("@3")])); expect(src.size()).toBe(1); expect(src.release(M1)).toBe(true); expect(src.release(M1)).toBe(false); expect(px()).toEqual([null, null, null]); expect(src.ensure(`mint:${M2}`)).toBe(true); await src.stop();
  });
  it("a client may subscribe the moment it asks: the key is known to the hub before the pool is found, and the price follows", async () => {
    const f = fakeConn(); const hub = new PriceHub(); let release: (v: { pool: string; dex: "pumpswap" }) => void = () => {};
    const src = new PoolSource({ hub, conn: f.conn, solUsdE6: () => 1n, resolve: () => new Promise((r) => { release = r as typeof release; }), coalesceMs: 10 }); src.start();
    expect(src.ensure(`mint:${M1}`)).toBe(true); expect(src.ensure("BTC")).toBe(false); expect(src.ensure("mint:short")).toBe(false);
    const got: any[] = []; const c = hub.addClient((fr) => { got.push(JSON.parse(fr)); return true; }); hub.setSubscription(c, [`mint:${M1}`]);
    expect(got.some((m) => m.t === "err")).toBe(false); // accepted, nothing to send yet
    release({ pool: POOL, dex: "pumpswap" }); await sleep(60); hub.flush();
    expect(got.find((m) => m.t === "px")?.d[0][1]).toBe(1); await src.stop();
  });
  it("a read that finishes after the pool was dropped leaves no listener behind and publishes nothing", async () => {
    const f = fakeConn(); let release: () => void = () => {}; const gate = new Promise<void>((r) => { release = r; });
    const inner = f.conn.getAccountInfo; f.conn.getAccountInfo = async (pk: PublicKey) => { await gate; return inner(pk); };
    const { hub, src } = make(f, { idleMs: 0 }); src.ensure(`mint:${M1}`); await sleep(30);
    src.sweep(new Set()); await sleep(10); release(); await sleep(40);
    expect(f.subs.size).toBe(0); expect(hub.current(`mint:${M1}`)).toBeNull(); await src.stop();
  });
  it("a change notified while the first read is in flight is not overwritten by that older read", async () => {
    const f = fakeConn(); let release: () => void = () => {}; const gate = new Promise<void>((r) => { release = r; });
    const inner = f.conn.getAccountInfo; f.conn.getAccountInfo = async (pk: PublicKey) => { const a = await inner(pk); await gate; return a; };
    const { hub, src } = make(f); src.ensure(`mint:${M1}`); await sleep(30);
    f.push(2_000_000); release(); await sleep(60);
    expect(hub.current(`mint:${M1}`)?.price).toBe(2); await src.stop();
  });
  it("a failed first read is tried again", async () => {
    const f = fakeConn(); const inner = f.conn.getAccountInfo; let n = 0; f.conn.getAccountInfo = async (pk: PublicKey) => { if (n++ === 0) throw new Error("rpc"); return inner(pk); };
    const { hub, src } = make(f, { retryMs: 20 }); src.ensure(`mint:${M1}`); await sleep(120);
    expect(hub.current(`mint:${M1}`)?.price).toBe(1); await src.stop();
  });
  it("a token with no supported pool is not priced and nothing is published", async () => {
    const f = fakeConn(); const hub = new PriceHub(); const src = new PoolSource({ hub, conn: f.conn, solUsdE6: () => 1n, resolve: async () => null }); src.start();
    src.ensure(`mint:${M3}`); await sleep(30); expect(src.size()).toBe(0); expect(hub.current(`mint:${M3}`)).toBeNull(); await src.stop();
  });
});
