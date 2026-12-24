/**
 * Pool-priced tokens: the price comes from the pool's own account changes, not from a timer.
 *
 * A subscription (`accountSubscribe`, over the RPC's websocket) on each account the price needs (the pool, and for constant-product pools its two vaults) wakes a re-pricing
 * with the SAME function the price feed uses (lib/priceStore/dexPoolReader.ts priceFromAccounts) over the bytes the notification carried: no RPC read per change.
 * The endpoint is `LIVE_POOL_RPC_URL` / `LIVE_POOL_WS_URL`: the free public one today, Helius (websocket now, LaserStream later) by changing those two values.
 * Alive = the RPC's slot stream keeps moving. After a gap longer than STALE_MS the watched accounts are read once again (a notification missed in the gap must not leave an old price standing).
 */
import { Connection, PublicKey, type AccountInfo } from "@solana/web3.js";
import { parseDexPool } from "@percolatorct/sdk";
import type { DexType } from "@percolatorct/sdk";
import { priceFromAccounts, type DecimalsCache } from "../../priceStore/dexPoolReader";
import { counted } from "../../feeds/rules";
import type { PoolFact } from "../../feeds/rules";
import type { PriceHub } from "../hub";
import { STALE_MS, parseMintKey } from "../protocol";
import { MORE_PROGRAMS, isMoreDex, parseMore, priceBperA, priceOf, type MoreDex, type MoreParsed } from "./pools-more";

export const POOL_SRC = "pool";
/** the dex codes of lib/feeds the price reader can price */
export type PoolDex = DexType | MoreDex;
export const DEX_OF_CODE: Record<string, PoolDex> = { rl: "raydium-clmm", ps: "pumpswap", md: "meteora-dlmm", rc: "raydium-cpmm", r4: "raydium-amm-v4", wp: "orca-whirlpool", m2: "meteora-damm-v2" };

/** the best pool of a token that the price reader can price: the deepest counted pool among the supported ones */
export function pickPool(pools: readonly PoolFact[]): { pool: string; dex: PoolDex; quote: string } | null {
  const ok = pools.filter((p) => DEX_OF_CODE[p.dex]).sort((a, b) => counted(b) - counted(a));
  return ok[0] ? { pool: ok[0].pool, dex: DEX_OF_CODE[ok[0].dex]!, quote: ok[0].quote } : null;
}

export interface PoolSourceOptions {
  hub: PriceHub;
  conn: Connection;
  /** SOL/USD (e6) for WSOL-quoted pools: the hub's own live SOL price */
  solUsdE6: () => bigint | undefined;
  resolve: (mint: string) => Promise<{ pool: string; dex: PoolDex } | null>;
  maxPools?: number;
  idleMs?: number;
  coalesceMs?: number;
  /** retry after a failed read */
  retryMs?: number;
  log?: (s: string) => void;
}
interface Watch { key: string; mint: string; scale: 0 | 3 | 6; pool: string; dex: PoolDex; more: MoreParsed | null; decs: { a: number; b: number } | null; cache: Map<string, AccountInfo<Buffer>>; subs: Map<string, number>; timer: ReturnType<typeof setTimeout> | null; touched: number; busy: boolean; again: boolean; dead: boolean; decimals: DecimalsCache }

export class PoolSource {
  private watches = new Map<string, Watch>();
  private pending = new Map<string, Promise<void>>();
  private lastSlot = 0;
  private slotSub: number | null = null;
  private o: Required<Omit<PoolSourceOptions, "hub" | "conn" | "solUsdE6" | "resolve">> & PoolSourceOptions;
  stats = { updates: 0, reads: 0, resyncs: 0 };
  constructor(o: PoolSourceOptions) { this.o = { maxPools: 40, idleMs: 60_000, coalesceMs: 50, retryMs: 2_000, log: () => {}, ...o }; }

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
  /** already watched or being found: asking again costs nothing */
  knows(key: string): boolean { return this.watches.has(key) || this.pending.has(key); }

  /**
   * make sure `key` ("mint:<mint>[@scale]") is being priced. The key is accepted at once (a client may subscribe to it while the pool is still being found) and gets its price when the first read lands;
   * false = refused: not a mint key, or the pool limit is reached.
   */
  ensure(key: string): boolean {
    if (!parseMintKey(key)) return false;
    const w = this.watches.get(key);
    if (w) { w.touched = Date.now(); return true; }
    if (this.pending.has(key)) return true;
    if (this.watches.size + this.pending.size >= this.o.maxPools) return false;
    this.o.hub.setOrder(key, [POOL_SRC]);
    const p = this.open(key).catch((e) => { this.o.hub.removeKey(key); this.o.log(`[live] pool ${key.slice(0, 14)} not priced: ${e instanceof Error ? e.message : e}`); }).finally(() => this.pending.delete(key));
    this.pending.set(key, p);
    return true;
  }
  /** drop pools nobody has asked for lately */
  sweep(wanted: ReadonlySet<string>): void {
    const now = Date.now();
    for (const w of [...this.watches.values()]) { if (wanted.has(w.key)) w.touched = now; else if (now - w.touched > this.o.idleMs) void this.drop(w); }
  }
  private async open(key: string): Promise<void> {
    const mk = parseMintKey(key);
    if (!mk) throw new Error("not a mint key");
    const found = await this.o.resolve(mk.mint);
    if (!found) throw new Error("no supported pool");
    const w: Watch = { key, mint: mk.mint, more: null, decs: null, scale: mk.scale, pool: found.pool, dex: found.dex, cache: new Map(), subs: new Map(), timer: null, touched: Date.now(), busy: false, again: false, dead: false, decimals: new Map() };
    this.watches.set(key, w);
    await this.reprice(w);
  }
  private async drop(w: Watch): Promise<void> {
    w.dead = true; this.watches.delete(w.key); this.o.hub.removeKey(w.key); if (w.timer) { clearTimeout(w.timer); w.timer = null; }
    for (const id of w.subs.values()) await this.o.conn.removeAccountChangeListener(id).catch(() => {});
    w.subs.clear();
  }
  private schedule(w: Watch, ms = this.o.coalesceMs): void {
    if (w.timer || w.dead) return;
    w.timer = setTimeout(() => { w.timer = null; void this.reprice(w); }, ms);
  }
  /** read through the notification cache; an account not seen yet is read once and then watched */
  private async account(w: Watch, pk: PublicKey): Promise<AccountInfo<Buffer> | null> {
    const k = pk.toBase58(), hit = w.cache.get(k);
    if (hit) return hit;
    // subscribe first, then read: a change between the two is seen by the subscription, and a newer notification is never overwritten by the (older) read
    if (!w.subs.has(k) && !w.dead) w.subs.set(k, this.o.conn.onAccountChange(pk, (a) => { w.cache.set(k, a); this.schedule(w); }, "confirmed"));
    this.stats.reads++;
    const info = await this.o.conn.getAccountInfo(pk, "confirmed");
    if (info && !w.cache.has(k) && !w.dead) w.cache.set(k, info);
    if (w.dead) for (const id of w.subs.values()) void this.o.conn.removeAccountChangeListener(id).catch(() => {}); // dropped while the read was in flight: no listener stays behind
    return w.cache.get(k) ?? info;
  }
  private async reprice(w: Watch): Promise<void> {
    if (w.busy) { w.again = true; return; }
    w.busy = true;
    try {
      do {
        w.again = false;
        const sol = this.o.solUsdE6();
        if (isMoreDex(w.dex)) { await this.repriceMore(w, sol); continue; }
        await this.scaleDecimals(w);
        const r = await priceFromAccounts(this.o.conn, { poolAddress: w.pool, dexType: w.dex, label: w.key }, w.decimals, sol, (pk) => this.account(w, pk));
        if (w.dead) return;
        // clmm has no decimals to scale: its e6 price is multiplied instead (the digits it lost are lost)
        const e6 = w.dex === "raydium-clmm" ? r.priceE6 * 10n ** BigInt(w.scale) : r.priceE6;
        if (!r.skipped && e6 > 0n) { this.stats.updates++; this.o.hub.update(w.key, POOL_SRC, Number(e6) / 1e6); }
      } while (w.again);
    } catch (e) { this.o.log(`[live] pool ${w.key.slice(0, 14)} read failed: ${e instanceof Error ? e.message : e}`); this.schedule(w, this.o.retryMs); }
    finally { w.busy = false; }
  }
  /** the four extra programs (pools-more.ts): the pool account and the accounts its price needs (vaults, open orders) come through the same cache and subscriptions as the others */
  private async repriceMore(w: Watch, sol: bigint | undefined): Promise<void> {
    const dex = w.dex as MoreDex;
    const pool = await this.account(w, new PublicKey(w.pool));
    if (!pool || w.dead) return;
    if (pool.owner.toBase58() !== MORE_PROGRAMS[dex]) throw new Error(`pool owner is not the ${dex} program`);
    const d = new Uint8Array(pool.data), parsed = (w.more = parseMore(dex, d));
    const deps = await Promise.all(parsed.deps.map((pk) => this.account(w, pk)));
    if (!w.decs) {
      w.decs = parsed.decimals;
      if (!w.decs) { const [a, b] = await Promise.all([parsed.mintA, parsed.mintB].map((m) => this.o.conn.getAccountInfo(m, "confirmed"))); if (!a || !b || a.data.length < 45 || b.data.length < 45) throw new Error("mint not found"); w.decs = { a: a.data[44]!, b: b.data[44]! }; }
    }
    const b = priceBperA(dex, d, deps.map((x) => (x ? new Uint8Array(x.data) : null)), w.decs);
    if (b === null || w.dead) return;
    const r = priceOf(parsed, w.mint, b, sol === undefined ? undefined : Number(sol) / 1e6);
    if (!r.ok) { this.o.log(`[live] pool ${w.key.slice(0, 14)} not priced: ${r.why}`); return; }
    this.stats.updates++; this.o.hub.update(w.key, POOL_SRC, r.usd * 10 ** w.scale);
  }
  /**
   * A micro-priced token's price in e6 per token has too few digits (BONK: 19 of 1,000,000). The reader's own trick (it already does it for SOL-quoted pools) is to price with the base
   * token's decimals raised: the answer is then e6 of a unit of 10^scale tokens, the unit the market itself trades in. DLMM and PumpSwap read decimals from this cache, so it is filled here.
   */
  private async scaleDecimals(w: Watch): Promise<void> {
    if (!w.scale || w.dex === "raydium-clmm" || w.decimals.has(w.pool) || isMoreDex(w.dex)) return;
    const pool = await this.account(w, new PublicKey(w.pool));
    if (!pool) return;
    const parsed = parseDexPool(w.dex, new PublicKey(w.pool), new Uint8Array(pool.data));
    const dec = async (mint: PublicKey) => { const a = await this.o.conn.getAccountInfo(mint, "confirmed"); if (!a || a.data.length < 45) throw new Error("mint not found"); return a.data[44]!; };
    const [b, q] = await Promise.all([dec(parsed.baseMint), dec(parsed.quoteMint)]);
    w.decimals.set(w.pool, { base: b + w.scale, quote: q });
  }
  /** after a gap: forget the cached bytes and price again from fresh reads */
  private async resync(w: Watch): Promise<void> { w.cache.clear(); await this.reprice(w); }
}
