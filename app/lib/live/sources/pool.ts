/**
 * Pool-priced tokens: the price comes from the pool's own account changes, not from a timer.
 *
 * A subscription (`accountSubscribe`, over the RPC's websocket) on each account the price needs (the pool, and for constant-product pools its two vaults) wakes a re-pricing
 * with the SAME function the price feed uses (lib/priceStore/dexPoolReader.ts priceFromAccounts) over the bytes the notification carried: no RPC read per change.
 * The endpoint is `LIVE_POOL_RPC_URL` / `LIVE_POOL_WS_URL`: the free public one today, Helius (websocket now, LaserStream later) by changing those two values.
 * Alive = the RPC's slot stream keeps moving. After a gap longer than STALE_MS the watched accounts are read once again (a notification missed in the gap must not leave an old price standing).
 */
import { Connection, PublicKey, type AccountInfo } from "@solana/web3.js";
import type { DexType } from "@percolatorct/sdk";
import { priceFromAccounts, type DecimalsCache } from "../../priceStore/dexPoolReader";
import { counted } from "../../feeds/rules";
import type { PoolFact } from "../../feeds/rules";
import type { PriceHub } from "../hub";
import { STALE_MS } from "../protocol";

export const POOL_SRC = "pool";
/** the dex codes of lib/feeds the price reader can price */
export const DEX_OF_CODE: Record<string, DexType> = { rl: "raydium-clmm", ps: "pumpswap", md: "meteora-dlmm" };

/** the best pool of a token that the price reader can price: the deepest counted pool among the supported ones */
export function pickPool(pools: readonly PoolFact[]): { pool: string; dex: DexType; quote: string } | null {
  const ok = pools.filter((p) => DEX_OF_CODE[p.dex]).sort((a, b) => counted(b) - counted(a));
  return ok[0] ? { pool: ok[0].pool, dex: DEX_OF_CODE[ok[0].dex]!, quote: ok[0].quote } : null;
}

export interface PoolSourceOptions {
  hub: PriceHub;
  conn: Connection;
  /** SOL/USD (e6) for WSOL-quoted pools: the hub's own live SOL price */
  solUsdE6: () => bigint | undefined;
  resolve: (mint: string) => Promise<{ pool: string; dex: DexType } | null>;
  maxPools?: number;
  idleMs?: number;
  coalesceMs?: number;
  log?: (s: string) => void;
}
interface Watch { key: string; pool: string; dex: DexType; cache: Map<string, AccountInfo<Buffer>>; subs: Map<string, number>; timer: ReturnType<typeof setTimeout> | null; touched: number; busy: boolean; again: boolean }

export class PoolSource {
  private watches = new Map<string, Watch>();
  private pending = new Map<string, Promise<void>>();
  private decimals: DecimalsCache = new Map();
  private lastSlot = 0;
  private slotSub: number | null = null;
  private o: Required<Omit<PoolSourceOptions, "hub" | "conn" | "solUsdE6" | "resolve">> & PoolSourceOptions;
  stats = { updates: 0, reads: 0, resyncs: 0 };
  constructor(o: PoolSourceOptions) { this.o = { maxPools: 40, idleMs: 60_000, coalesceMs: 50, log: () => {}, ...o }; }

  start(): void {
    this.slotSub = this.o.conn.onSlotChange(() => {
      const now = Date.now(), gap = this.lastSlot ? now - this.lastSlot : 0;
      this.lastSlot = now;
      if (gap > STALE_MS) { this.o.hub.reset(POOL_SRC); this.stats.resyncs++; for (const w of this.watches.values()) void this.resync(w); }
      this.o.hub.aliveSource(POOL_SRC);
    });
  }
  async stop(): Promise<void> {
    if (this.slotSub !== null) await this.o.conn.removeSlotChangeListener(this.slotSub).catch(() => {});
    for (const w of [...this.watches.values()]) await this.drop(w);
  }
  size(): number { return this.watches.size; }

  /** make sure `key` ("mint:<mint>") is being priced; false = it cannot be (no supported pool, or the pool limit is reached) */
  ensure(key: string): void {
    const w = this.watches.get(key);
    if (w) { w.touched = Date.now(); return; }
    if (this.pending.has(key) || this.watches.size + this.pending.size >= this.o.maxPools) return;
    const p = this.open(key).catch((e) => this.o.log(`[live] pool ${key.slice(0, 14)} not priced: ${e instanceof Error ? e.message : e}`)).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
  }
  /** drop pools nobody has asked for lately */
  sweep(wanted: ReadonlySet<string>): void {
    const now = Date.now();
    for (const w of [...this.watches.values()]) { if (wanted.has(w.key)) w.touched = now; else if (now - w.touched > this.o.idleMs) void this.drop(w); }
  }
  private async open(key: string): Promise<void> {
    const found = await this.o.resolve(key.slice(5));
    if (!found) throw new Error("no supported pool");
    const w: Watch = { key, pool: found.pool, dex: found.dex, cache: new Map(), subs: new Map(), timer: null, touched: Date.now(), busy: false, again: false };
    this.watches.set(key, w);
    this.o.hub.setOrder(key, [POOL_SRC]);
    await this.reprice(w);
  }
  private async drop(w: Watch): Promise<void> {
    this.watches.delete(w.key); if (w.timer) clearTimeout(w.timer);
    for (const id of w.subs.values()) await this.o.conn.removeAccountChangeListener(id).catch(() => {});
    w.subs.clear();
  }
  private schedule(w: Watch): void {
    if (w.timer) return;
    w.timer = setTimeout(() => { w.timer = null; void this.reprice(w); }, this.o.coalesceMs);
  }
  /** read through the notification cache; an account not seen yet is read once and then watched */
  private async account(w: Watch, pk: PublicKey): Promise<AccountInfo<Buffer> | null> {
    const k = pk.toBase58(), hit = w.cache.get(k);
    if (hit) return hit;
    this.stats.reads++;
    const info = await this.o.conn.getAccountInfo(pk, "confirmed");
    if (info) w.cache.set(k, info);
    if (!w.subs.has(k)) w.subs.set(k, this.o.conn.onAccountChange(pk, (a) => { w.cache.set(k, a); this.schedule(w); }, "confirmed"));
    return info;
  }
  private async reprice(w: Watch): Promise<void> {
    if (w.busy) { w.again = true; return; }
    w.busy = true;
    try {
      do {
        w.again = false;
        const sol = this.o.solUsdE6();
        const r = await priceFromAccounts(this.o.conn, { poolAddress: w.pool, dexType: w.dex, label: w.key }, this.decimals, sol, (pk) => this.account(w, pk));
        if (!r.skipped && r.priceE6 > 0n) { this.stats.updates++; this.o.hub.update(w.key, POOL_SRC, Number(r.priceE6) / 1e6); }
      } while (w.again);
    } catch (e) { this.o.log(`[live] pool ${w.key.slice(0, 14)} read failed: ${e instanceof Error ? e.message : e}`); }
    finally { w.busy = false; }
  }
  /** after a gap: forget the cached bytes and price again from fresh reads */
  private async resync(w: Watch): Promise<void> { w.cache.clear(); await this.reprice(w); }
}
