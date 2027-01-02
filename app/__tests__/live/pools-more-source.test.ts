// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { PriceHub } from "@/lib/live/hub";
import { PoolSource } from "@/lib/live/sources/pool";
import { parseMore, MORE_PROGRAMS, type MoreDex } from "@/lib/live/sources/pools-more";

const fx = JSON.parse(readFileSync(join(__dirname, "fixtures/more-pools.json"), "utf8")) as { pools: { dex: MoreDex; pool: string; token: string; solUsd: number; ref: number | null; pairLabel: string; poolData: string; deps: (string | null)[]; mintDecimals: number[] }[] };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** a chain that holds the fixture's accounts: reads and subscriptions by address, and `push` delivers a changed account to its subscribers */
function chain(f: (typeof fx.pools)[number]) {
  const p = parseMore(f.dex, new Uint8Array(Buffer.from(f.poolData, "base64")));
  const acc = new Map<string, { data: Buffer; owner: PublicKey }>();
  acc.set(f.pool, { data: Buffer.from(f.poolData, "base64"), owner: new PublicKey(MORE_PROGRAMS[f.dex]) });
  p.deps.forEach((pk, i) => { if (f.deps[i]) acc.set(pk.toBase58(), { data: Buffer.from(f.deps[i]!, "base64"), owner: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") }); });
  [p.mintA, p.mintB].forEach((m, i) => { const d = Buffer.alloc(82); d[44] = f.mintDecimals[i]!; acc.set(m.toBase58(), { data: d, owner: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") }); });
  const subs = new Map<number, { k: string; cb: (a: { data: Buffer; owner: PublicKey }) => void }>(); let id = 0; const reads: string[] = [];
  return {
    subs, reads, acc, p,
    push: (k: string, data: Buffer) => { const a = { ...acc.get(k)!, data }; acc.set(k, a); for (const s of subs.values()) if (s.k === k) s.cb(a); },
    conn: {
      getAccountInfo: async (pk: PublicKey) => { reads.push(pk.toBase58()); return acc.get(pk.toBase58()) ?? null; },
      onAccountChange: (pk: PublicKey, cb: (a: { data: Buffer; owner: PublicKey }) => void) => { subs.set(++id, { k: pk.toBase58(), cb }); return id; },
      removeAccountChangeListener: async (i: number) => { subs.delete(i); },
      onSlotChange: () => 1, removeSlotChangeListener: async () => {},
    } as never,
  };
}
const mint = (f: (typeof fx.pools)[number]) => `mint:${f.token}`;

describe("PoolSource on the four extra programs", () => {
  for (const f of fx.pools) {
    it(`${f.dex} ${f.pairLabel}: priced from the account bytes it was notified of (within 1.5% of DexScreener), nothing read twice`, async () => {
      const c = chain(f), hub = new PriceHub(); const src = new PoolSource({ hub, conn: c.conn, solUsdE6: () => BigInt(Math.round(f.solUsd * 1e6)), resolve: async () => ({ pool: f.pool, dex: f.dex }), coalesceMs: 5 }); src.start();
      expect(src.ensure(mint(f))).toBe(true); await sleep(60);
      const cur = hub.current(mint(f)); expect(cur).not.toBeNull();
      expect(Math.abs(cur!.price / f.ref! - 1)).toBeLessThan(0.015);
      expect(new Set(c.reads).size).toBe(c.reads.length); // every account is read once; later changes come as notifications
      expect(c.subs.size).toBeGreaterThanOrEqual(1);
      await src.stop(); expect(c.subs.size).toBe(0);
    });
  }
  it("a change of the pool account moves the price with no further read (concentrated-liquidity pool: its sqrt price); a vault change moves a constant-product pool", async () => {
    const wp = fx.pools.find((x) => x.dex === "orca-whirlpool")!, c = chain(wp), hub = new PriceHub();
    const src = new PoolSource({ hub, conn: c.conn, solUsdE6: () => BigInt(Math.round(wp.solUsd * 1e6)), resolve: async () => ({ pool: wp.pool, dex: wp.dex }), coalesceMs: 5 }); src.start();
    src.ensure(mint(wp)); await sleep(60); const before = hub.current(mint(wp))!.price, reads = c.reads.length;
    const d = Buffer.from(wp.poolData, "base64"); const sq = (d.readBigUInt64LE(65) | (d.readBigUInt64LE(73) << 64n)) * 2n; d.writeBigUInt64LE(sq & 0xffffffffffffffffn, 65); d.writeBigUInt64LE(sq >> 64n, 73); // sqrt price x2 => the pool's B-per-A price x4
    c.push(wp.pool, d); await sleep(40);
    const after = hub.current(mint(wp))!.price; expect(after).not.toBeCloseTo(before, 6); expect(c.reads.length).toBe(reads); await src.stop();
    const cp = fx.pools.find((x) => x.dex === "raydium-cpmm" && x.pairLabel === "USELESS/SOL")!, c2 = chain(cp), hub2 = new PriceHub();
    const s2 = new PoolSource({ hub: hub2, conn: c2.conn, solUsdE6: () => BigInt(Math.round(cp.solUsd * 1e6)), resolve: async () => ({ pool: cp.pool, dex: cp.dex }), coalesceMs: 5 }); s2.start();
    s2.ensure(mint(cp)); await sleep(60); const p0 = hub2.current(mint(cp))!.price;
    const vault = c2.p.deps[0]!.toBase58(), vd = Buffer.from(c2.acc.get(vault)!.data); vd.writeBigUInt64LE(vd.readBigUInt64LE(64) * 2n, 64); // twice the SOL in the pool: the token is worth twice as much
    c2.push(vault, vd); await sleep(40); expect(hub2.current(mint(cp))!.price / p0).toBeGreaterThan(1.9); await s2.stop();
  });
  it("a unit key (@3) prices per 1000 tokens; a pool owned by another program is refused, not priced", async () => {
    const f = fx.pools.find((x) => x.pairLabel === "CLANKER/SOL")!, c = chain(f), hub = new PriceHub();
    const src = new PoolSource({ hub, conn: c.conn, solUsdE6: () => BigInt(Math.round(f.solUsd * 1e6)), resolve: async () => ({ pool: f.pool, dex: f.dex }), coalesceMs: 5 }); src.start();
    src.ensure(mint(f)); src.ensure(`mint:${f.token}@3`); await sleep(80);
    expect(hub.current(`mint:${f.token}@3`)!.price / hub.current(mint(f))!.price).toBeCloseTo(1000, 6);
    const bad = chain(f); bad.acc.set(f.pool, { ...bad.acc.get(f.pool)!, owner: new PublicKey("11111111111111111111111111111111") });
    const hub2 = new PriceHub(), s2 = new PoolSource({ hub: hub2, conn: bad.conn, solUsdE6: () => 1n, resolve: async () => ({ pool: f.pool, dex: f.dex }), coalesceMs: 5 }); s2.start();
    s2.ensure(mint(f)); await sleep(60); expect(hub2.current(mint(f))).toBeNull();
    await src.stop(); await s2.stop();
  });
});
