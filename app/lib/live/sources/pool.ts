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
import { STALE_MS, mintKey, parseMintKey } from "../protocol";
import { MORE_PROGRAMS, isMoreDex, parseMore, priceBperA, priceOf, type MoreDex, type MoreParsed } from "./pools-more";

export const POOL_SRC = "pool";
/** the dex codes of lib/feeds the price reader can price */
export type PoolDex = DexType | MoreDex;
export const DEX_OF_CODE: Record<string, PoolDex> = { rl: "raydium-clmm", ps: "pumpswap", md: "meteora-dlmm", rc: "raydium-cpmm", r4: "raydium-amm-v4", wp: "orca-whirlpool", m2: "meteora-damm-v2" };

/** The best pool of a token that the price reader can price: the deepest counted pool among the supported ones. A Meteora DLMM pool only when there is no other: its bins are not read, the price servers take
 *  nothing from it, and next to an empty bin anybody moves its price for nothing */
export function pickPool(pools: readonly PoolFact[]): { pool: string; dex: PoolDex; quote: string } | null {
  const ok = pools.filter((p) => DEX_OF_CODE[p.dex]).sort((a, b) => Number(a.dex === "md") - Number(b.dex === "md") || counted(b) - counted(a));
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
  /** a watched token's pool is asked for again this often: the busy pool of a token changes, and a token somebody always watches would keep its first one */
  rechooseMs?: number;
  log?: (s: string) => void;
}
/** one part in this many: 0.01 % */
const SOL_STEP = 10_000n;
type Scale = 0 | 3 | 6;
/** one token: one place, one set of account subscriptions, whichever of its units are asked for (`scales`; it is priced in the largest, where it has the most digits) */
interface Watch { mint: string; scales: Set<Scale>; pool: string; dex: PoolDex; more: MoreParsed | null; decs: { a: number; b: number } | null; cache: Map<string, AccountInfo<Buffer>>; subs: Map<string, number>; timer: ReturnType<typeof setTimeout> | null; touched: number; chosenAt: number; busy: boolean; again: boolean; dead: boolean; /** SOL/USD (e6) that the last price was made with */ sol?: bigint; /** per unit: see scaleDecimals */ decimals: Map<Scale, DecimalsCache> }
const largest = (s: ReadonlySet<Scale>): Scale => (s.has(6) ? 6 : s.has(3) ? 3 : 0);

export class PoolSource {
  /** by mint */
  private watches = new Map<string, Watch>();
  private pending = new Map<string, Set<Scale>>();
  private stopped = false;
  private lastSlot = 0;
  private slotSub: number | null = null;
  private o: Required<Omit<PoolSourceOptions, "hub" | "conn" | "solUsdE6" | "resolve">> & PoolSourceOptions;
  stats = { updates: 0, reads: 0, resyncs: 0, notes: 0, noteBytes: 0 };
  constructor(o: PoolSourceOptions) { this.o = { maxPools: 40, idleMs: 60_000, coalesceMs: 50, retryMs: 2_000, rechooseMs: 300_000, log: () => {}, ...o }; }
  /** account subscriptions open now (the slot subscription is one more) */
  subs(): number { let n = 0; for (const w of this.watches.values()) n += w.subs.size; return n; }

  start(): void {
    this.stopped = false;
    this.slotSub = this.o.conn.onSlotChange(() => {
      const now = Date.now(), gap = this.lastSlot ? now - this.lastSlot : 0;
      this.lastSlot = now;
      if (gap > STALE_MS) { this.o.hub.reset(POOL_SRC); this.stats.resyncs++; for (const w of this.watches.values()) void this.resync(w); }
      this.o.hub.aliveSource(POOL_SRC); this.followSol();
    });
  }
  async stop(): Promise<void> {
    this.stopped = true;
    for (const [mint, scales] of [...this.pending]) this.forget(mint, scales); // one that is still being found never takes a place
    if (this.slotSub !== null) await this.o.conn.removeSlotChangeListener(this.slotSub).catch(() => {});
    for (const w of [...this.watches.values()]) await this.drop(w);
  }
  size(): number { return this.watches.size; }
  /** its token is watched or being found: asking for it costs nothing */
  knows(key: string): boolean { const m = parseMintKey(key)?.mint; return !!m && (this.watches.has(m) || this.pending.has(m)); }
  full(): boolean { return this.watches.size + this.pending.size >= this.o.maxPools; }
  /** the tokens that have a place, the one longest without a visitor first */
  places(): string[] { return [...this.watches.values()].sort((a, b) => a.touched - b.touched).map((w) => w.mint); }
  /** gives a token's place away (server.ts makeRoom) */
  release(mint: string): boolean { const w = this.watches.get(mint); if (!w) return false; void this.drop(w); return true; }

  /**
   * make sure `key` ("mint:<mint>[@scale]") is being priced. The key is accepted at once (a client may subscribe to it while the pool is still being found) and gets its price when the first read lands;
   * false = refused: not a mint key, or the pool limit is reached.
   */
  ensure(key: string): boolean {
    const mk = parseMintKey(key);
    if (!mk) return false;
    const w = this.watches.get(mk.mint), scales = w?.scales ?? this.pending.get(mk.mint);
    if (w) w.touched = Date.now();
    if (scales) { if (!scales.has(mk.scale)) { scales.add(mk.scale); this.o.hub.setOrder(key, [POOL_SRC]); if (w) void this.reprice(w); } return true; }
    if (this.full()) return false;
    const asked = new Set<Scale>([mk.scale]);
    this.o.hub.setOrder(key, [POOL_SRC]);
    this.pending.set(mk.mint, asked);
    void this.open(mk.mint, asked).catch((e) => { this.forget(mk.mint, asked); this.o.log(`[live] pool ${mk.mint.slice(0, 9)} not priced: ${e instanceof Error ? e.message : e}`); });
    return true;
  }
  private forget(mint: string, scales: ReadonlySet<Scale>): void { this.pending.delete(mint); for (const x of scales) this.o.hub.removeKey(mintKey(mint, x)); }
  /** drop pools nobody has asked for lately */
  sweep(wanted: ReadonlySet<string>): void {
    const now = Date.now();
    for (const w of [...this.watches.values()]) {
      if (![...w.scales].some((x) => wanted.has(mintKey(w.mint, x)))) { if (now - w.touched > this.o.idleMs) void this.drop(w); continue; }
      w.touched = now;
      if (now - w.chosenAt >= this.o.rechooseMs) { w.chosenAt = now; void this.rechoose(w).catch(() => {}); } // no answer: the pool stays
    }
  }
  private async rechoose(w: Watch): Promise<void> {
    const found = await this.o.resolve(w.mint);
    if (this.stopped || w.dead || found?.pool === w.pool) return;
    const scales = [...w.scales];
    await Promise.all([this.drop(w), ...(found ? scales.map((x) => this.ensure(mintKey(w.mint, x))) : [])]);
  }
  private async open(mint: string, scales: Set<Scale>): Promise<void> {
    const found = await this.o.resolve(mint);
    if (this.stopped || this.pending.get(mint) !== scales) return;
    if (!found) throw new Error("no supported pool");
    const w: Watch = { mint, scales, more: null, decs: null, pool: found.pool, dex: found.dex, cache: new Map(), subs: new Map(), timer: null, touched: Date.now(), chosenAt: Date.now(), busy: false, again: false, dead: false, decimals: new Map() };
    this.watches.set(mint, w); this.pending.delete(mint);
    await this.reprice(w);
  }
  /** Most tokens trade against SOL, and nothing in a quiet pool changes when SOL moves: it is priced again from the bytes that are here already, as soon as SOL is SOL_STEP away from what its last price was made with */
  private followSol(): void {
    const sol = this.o.solUsdE6(); if (sol === undefined) return;
    for (const w of this.watches.values()) { const was = w.sol; if (was !== undefined && (sol > was ? sol - was : was - sol) * SOL_STEP >= was) this.schedule(w); }
  }
  private async drop(w: Watch): Promise<void> {
    w.dead = true; this.watches.delete(w.mint); this.forget(w.mint, w.scales); if (w.timer) { clearTimeout(w.timer); w.timer = null; }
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
    // "processed": for looking at only, and half a second sooner than "confirmed"; a price off the servers' by 2 % is not shown anyway
    if (!w.subs.has(k) && !w.dead) w.subs.set(k, this.o.conn.onAccountChange(pk, (a) => { this.stats.notes++; this.stats.noteBytes += Math.ceil(a.data.length * 4 / 3) + 300; w.cache.set(k, a); this.schedule(w); }, "processed"));
    this.stats.reads++;
    const info = await this.o.conn.getAccountInfo(pk, "processed");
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
        const sol = (w.sol = this.o.solUsdE6());
        if (isMoreDex(w.dex)) { await this.repriceMore(w, sol); continue; }
        const scale = largest(w.scales), decimals = await this.scaleDecimals(w, scale);
        const r = await priceFromAccounts(this.o.conn, { poolAddress: w.pool, dexType: w.dex, label: w.mint }, decimals, sol, (pk) => this.account(w, pk));
        if (w.dead) return;
        // the SOL price is not there just now: a quiet pool tells nobody when it is back, so it is asked for again
        if (r.skipped && sol === undefined) this.schedule(w, this.o.retryMs);
        // clmm has its decimals in the pool and not from the cache, so its price is always for one token. `usd` has all the digits, also of a token under a millionth of a dollar
        const usd = r.usd ?? (r.skipped ? 0 : Number(r.priceE6) / 1e6);
        if (usd > 0) this.publish(w, usd, w.dex === "raydium-clmm" ? 0 : scale); else this.unprice(w);
      } while (w.again);
    } catch (e) { this.unprice(w); this.o.log(`[live] pool ${w.mint.slice(0, 9)} read failed: ${e instanceof Error ? e.message : e}`); this.schedule(w, this.o.retryMs); }
    finally { w.busy = false; }
  }
  /** the four extra programs (pools-more.ts): the pool account and the accounts its price needs (vaults, open orders) come through the same cache and subscriptions as the others */
  private async repriceMore(w: Watch, sol: bigint | undefined): Promise<void> {
    const dex = w.dex as MoreDex;
    const pool = await this.account(w, new PublicKey(w.pool));
    if (w.dead) return;
    if (!pool) { this.unprice(w); return; }
    if (pool.owner.toBase58() !== MORE_PROGRAMS[dex]) throw new Error(`pool owner is not the ${dex} program`);
    const d = new Uint8Array(pool.data), parsed = (w.more = parseMore(dex, d));
    const deps = await Promise.all(parsed.deps.map((pk) => this.account(w, pk)));
    if (!w.decs) {
      w.decs = parsed.decimals;
      if (!w.decs) { const [a, b] = await Promise.all([parsed.mintA, parsed.mintB].map((m) => this.o.conn.getAccountInfo(m, "confirmed"))); if (!a || !b || a.data.length < 45 || b.data.length < 45) throw new Error("mint not found"); w.decs = { a: a.data[44]!, b: b.data[44]! }; }
    }
    const b = priceBperA(dex, d, deps.map((x) => (x ? new Uint8Array(x.data) : null)), w.decs);
    if (w.dead) return;
    if (b === null) { this.unprice(w); return; }
    const r = priceOf(parsed, w.mint, b, sol === undefined ? undefined : Number(sol) / 1e6);
    if (!r.ok) { this.unprice(w); if (sol === undefined) this.schedule(w, this.o.retryMs); this.o.log(`[live] pool ${w.mint.slice(0, 9)} not priced: ${r.why}`); return; }
    this.publish(w, r.usd, 0);
  }
  /** `price` is for 10^`at` tokens; every unit somebody asked for hears it */
  private publish(w: Watch, price: number, at: Scale): void { this.stats.updates++; for (const x of w.scales) this.o.hub.update(mintKey(w.mint, x), POOL_SRC, x >= at ? price * 10 ** (x - at) : price / 10 ** (at - x)); }
  /** no price can be read now (dry, closed, no SOL price): the last one is not shown as live any more, however alive the connection is */
  private unprice(w: Watch): void { if (!w.dead) for (const x of w.scales) this.o.hub.clear(mintKey(w.mint, x), POOL_SRC); }
  /**
   * A micro-priced token's price in e6 per token has too few digits (BONK: 19 of 1,000,000). The reader's own trick (it already does it for SOL-quoted pools) is to price with the base
   * token's decimals raised: the answer is then e6 of a unit of 10^scale tokens, the unit the market itself trades in. DLMM and PumpSwap read decimals from this cache, so it is filled here.
   */
  private async scaleDecimals(w: Watch, scale: Scale): Promise<DecimalsCache> {
    const had = w.decimals.get(scale), cache: DecimalsCache = had ?? new Map();
    w.decimals.set(scale, cache);
    if (!scale || w.dex === "raydium-clmm" || cache.has(w.pool) || isMoreDex(w.dex)) return cache;
    const pool = await this.account(w, new PublicKey(w.pool));
    if (!pool) return cache;
    const parsed = parseDexPool(w.dex, new PublicKey(w.pool), new Uint8Array(pool.data));
    const dec = async (mint: PublicKey) => { const a = await this.o.conn.getAccountInfo(mint, "confirmed"); if (!a || a.data.length < 45) throw new Error("mint not found"); return a.data[44]!; };
    const [b, q] = await Promise.all([dec(parsed.baseMint), dec(parsed.quoteMint)]);
    cache.set(w.pool, { base: b + scale, quote: q });
    return cache;
  }
  /** after a gap: forget the cached bytes and price again from fresh reads */
  private async resync(w: Watch): Promise<void> { w.cache.clear(); await this.reprice(w); }
}
