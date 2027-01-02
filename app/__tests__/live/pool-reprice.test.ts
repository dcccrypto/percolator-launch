// @vitest-environment node
/** From the pool's bytes to the key a page listens to: real pools of 23 Dec 2026, the real reader. A tiny price keeps its digits; a pool that has no price any more takes its last one down. */
import { afterEach, describe, expect, it } from "vitest";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { PriceHub } from "@/lib/live/hub";
import { PoolSource } from "@/lib/live/sources/pool";
import { mintKey } from "@/lib/live/protocol";
import fx from "./fixtures/user-pools.json";

type Acc = { address: string; owner: string; data: string };
type Row = { leg: { dex: string; pool: string; baseMint: string; quoteMint: string; baseDecimals: number; quoteDecimals: number }; account: Acc; vaultA?: Acc; vaultB?: Acc; jupiterUsd: number };
const rows = fx as unknown as Record<string, Row>, SOL = BigInt(Math.round(fx.solUsd * 1e6)), sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let src: PoolSource | null = null; afterEach(async () => { await src?.stop(); src = null; });

const open = async (k: string, o: { change?: (d: Buffer) => void; scale?: 0 | 3 | 6 } = {}) => {
  const r = rows[k]!, subs = new Map<string, (a: unknown) => void>(), mint = (d: number) => { const b = Buffer.alloc(82); b[44] = d; return b; };
  const at = new Map<string, { owner: PublicKey; data: Buffer }>([r.account, r.vaultA, r.vaultB].flatMap((a) => (a ? [[a.address, { owner: new PublicKey(a.owner), data: Buffer.from(a.data, "base64") }] as const] : [])));
  at.set(r.leg.baseMint, { owner: SystemProgram.programId, data: mint(r.leg.baseDecimals) }); at.set(r.leg.quoteMint, { owner: SystemProgram.programId, data: mint(r.leg.quoteDecimals) });
  o.change?.(at.get(r.leg.pool)!.data);
  let slot = () => {}; const sol = { now: SOL as bigint | undefined }, hub = new PriceHub(), key = mintKey(r.leg.baseMint, o.scale ?? 0);
  const conn = { getAccountInfo: async (pk: PublicKey) => at.get(pk.toBase58()) ?? null, onAccountChange: (pk: PublicKey, cb: (a: unknown) => void) => { subs.set(pk.toBase58(), cb); return subs.size; }, removeAccountChangeListener: async () => {}, onSlotChange: (cb: () => void) => { slot = cb; return 1; }, removeSlotChangeListener: async () => {} };
  src = new PoolSource({ hub, conn: conn as never, solUsdE6: () => sol.now, resolve: async () => ({ pool: r.leg.pool, dex: r.leg.dex as never }), coalesceMs: 5, retryMs: 20 }); src.start(); src.ensure(key); await sleep(60); slot();
  const tell = async (address: string, change: (a: { owner: PublicKey; data: Buffer }) => void) => { const a = at.get(address)!, next = { owner: a.owner, data: Buffer.from(a.data) }; change(next); at.set(address, next); subs.get(address)!(next); await sleep(40); slot(); };
  return { r, hub, key, sol, tell, px: () => hub.current(key)?.price ?? null, age: () => hub.aliveAge(key) };
};
const root = (d: Buffer, price: number) => { const v = BigInt(Math.round(Math.sqrt(price) * 2 ** 64)); d.writeBigUInt64LE(v & ((1n << 64n) - 1n), 253); d.writeBigUInt64LE(v >> 64n, 261); };

describe("from the pool's bytes to the page", () => {
  it.each(["pumpswap_neet_sol", "clmm_trump_usdc", "clmm_ray_sol"])("%s: the page's price is the pool's, in every unit", async (k) => {
    for (const scale of [0, 3, 6] as const) { const a = await open(k, { scale }); expect(Math.abs(a.px()! / 10 ** scale / a.r.jupiterUsd - 1)).toBeLessThan(0.015); await src!.stop(); }
  });
  it("a token worth 0.4 millionths of a dollar has a price, with its digits", async () => {
    for (const scale of [0, 6] as const) { const a = await open("clmm_trump_usdc", { scale, change: (d) => root(d, 0.0000004321) }); expect(a.px()! / 10 ** scale / 0.0000004321).toBeCloseTo(1, 6); await src!.stop(); }
  });
  it("concentrated pool: its liquidity leaves, the price goes; it comes back, the price is there again", async () => {
    const a = await open("clmm_trump_usdc"), was = a.px(), full = Buffer.from(rows.clmm_trump_usdc!.account.data, "base64"); expect(was).toBeGreaterThan(0);
    await a.tell(a.r.leg.pool, (x) => { x.data.fill(0, 237, 253); }); expect(a.px()).toBeNull(); expect(a.age()).toBe(-1);
    await a.tell(a.r.leg.pool, (x) => { full.copy(x.data); }); expect(a.px()).toBe(was);
  });
  it("PumpSwap: an emptied vault, and a closed pool, take the price down", async () => {
    const a = await open("pumpswap_neet_sol"); expect(a.px()).toBeGreaterThan(0);
    await a.tell(a.r.vaultA!.address, (x) => { x.data.fill(0, 64, 72); }); expect(a.px()).toBeNull(); await src!.stop();
    const b = await open("pumpswap_neet_sol"); expect(b.px()).toBeGreaterThan(0);
    await b.tell(b.r.leg.pool, (x) => { x.owner = SystemProgram.programId; x.data = Buffer.alloc(0); }); expect(b.px()).toBeNull();
  });
  it("the SOL price is gone when the pool moves: nothing is shown as live, and it is back by itself with the SOL price", async () => {
    const a = await open("pumpswap_neet_sol"); a.sol.now = undefined; await a.tell(a.r.leg.pool, () => {}); expect(a.px()).toBeNull();
    a.sol.now = SOL; await sleep(80); expect(a.px()).toBeGreaterThan(0);
  });
  it("Raydium CPMM (read by the other reader): an emptied vault, a closed pool and a lost SOL price each take the price down, and a new one comes back", async () => {
    const id = (n: number) => new PublicKey(Buffer.alloc(32, n)), [pool, token, va, vb] = [id(11), id(12), id(13), id(14)] as [PublicKey, PublicKey, PublicKey, PublicKey], CPMM = new PublicKey("CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C");
    const vault = (v: bigint) => { const b = Buffer.alloc(165); b.writeBigUInt64LE(v, 64); return b; }, d = Buffer.alloc(637); va.toBuffer().copy(d, 72); vb.toBuffer().copy(d, 104); token.toBuffer().copy(d, 168); new PublicKey("So11111111111111111111111111111111111111112").toBuffer().copy(d, 200); d[331] = 6; d[332] = 9;
    const at = new Map([[pool.toBase58(), { owner: CPMM, data: d }], [va.toBase58(), { owner: CPMM, data: vault(10n ** 12n) }], [vb.toBase58(), { owner: CPMM, data: vault(10n ** 10n) }]]), subs = new Map<string, (a: unknown) => void>(), sol = { now: 150_000_000n as bigint | undefined }, hub = new PriceHub(), key = mintKey(token.toBase58()); let slot = () => {};
    src = new PoolSource({ hub, conn: { getAccountInfo: async (pk: PublicKey) => at.get(pk.toBase58()) ?? null, onAccountChange: (pk: PublicKey, cb: (a: unknown) => void) => { subs.set(pk.toBase58(), cb); return subs.size; }, removeAccountChangeListener: async () => {}, onSlotChange: (cb: () => void) => { slot = cb; return 1; }, removeSlotChangeListener: async () => {} } as never, solUsdE6: () => sol.now, resolve: async () => ({ pool: pool.toBase58(), dex: "raydium-cpmm" }), coalesceMs: 5, retryMs: 20 });
    const say = async (pk: PublicKey, a: unknown) => { subs.get(pk.toBase58())!(a); await sleep(40); slot(); return hub.current(key)?.price ?? null; };
    src.start(); src.ensure(key); await sleep(60); slot(); expect(hub.current(key)?.price).toBeCloseTo(0.0015, 9);
    expect(await say(vb, { owner: CPMM, data: vault(0n) })).toBeNull(); expect(await say(vb, { owner: CPMM, data: vault(2n * 10n ** 10n) })).toBeCloseTo(0.003, 9);
    sol.now = undefined; expect(await say(vb, { owner: CPMM, data: vault(10n ** 10n) })).toBeNull(); sol.now = 150_000_000n; await sleep(60); expect(hub.current(key)?.price).toBeCloseTo(0.0015, 9);
    expect(await say(pool, { owner: SystemProgram.programId, data: Buffer.alloc(0) })).toBeNull();
  });
});
