/**
 * Server side of the page's price: the chosen pool of every token that somebody is looking at, read from mainnet in ONE getMultipleAccounts at most every `ttlMs`,
 * however many tokens and however many visitors. No websocket and no key in the browser; the RPC load does not grow with the audience. FOR LOOKING AT ONLY.
 */
import { PublicKey, type Connection } from "@solana/web3.js";
import { MAX_BYTES, SLICE, type Fetch } from "./collect";
import { QUOTES, SOL_USD_LEG, SOL_MINT, type DexCode } from "./user-policy";
import { priceFromAccounts, type DecimalsCache } from "../priceStore/dexPoolReader";
import { pickPagePool, seenPairs, verified, type Account, type PageCandidate } from "./page-pool";
import { CLOCK_KEY, oracleOf } from "./pool-clock";
import { MORE_PROGRAMS, parseMore, priceBperA, priceOf, type MoreDex } from "./pools-more";

const MORE_OF: Partial<Record<DexCode, MoreDex>> = { rc: "raydium-cpmm", r4: "raydium-amm-v4", wp: "orca-whirlpool", m2: "meteora-damm-v2" };
const SDK_OF: Partial<Record<DexCode, "raydium-clmm" | "pumpswap">> = { rl: "raydium-clmm", ps: "pumpswap" };

export interface PagePriceNow { px: number; pool: string; dex: DexCode; /** since the accounts were read */ ageMs: number }
/** the free mainnet nodes, tried in this order after the configured one; either refuses an address that asks too much */
export const FREE_RPCS = ["https://api.mainnet-beta.solana.com", "https://solana-rpc.publicnode.com"] as const;
export const BACK_MS = 60_000;

export interface PageReaderOptions { /** mainnet nodes, best first: the next is asked when one refuses, and the first again after a minute */ rpcUrl: string | readonly string[]; /** the tokens that have a market (market-mints.ts): no other is looked at; unset = any (tests) */ listed?: (mint: string) => Promise<boolean>; fetch?: Fetch; now?: () => number; ttlMs?: number; chooseMs?: number; maxTokens?: number; newPerMin?: number; idleMs?: number }
interface Token { mint: string; pool: PageCandidate | null; chosenAt: number; usedAt: number; choosing: Promise<void> | null; /** accounts the pool's price needs besides the pool */ deps: string[] }

export class PageReader {
  private tokens = new Map<string, Token>();
  private seen = new Map<string, Account | null>();
  /** decimals, which never change: the three quote mints are known, a token's come with the check of its pools */
  private mints = new Map<string, number>(Object.values(QUOTES).map((q) => [q.mint, q.decimals]));
  private readAt = -Infinity;
  private failedAt = -Infinity;
  private reading: Promise<void> | null = null;
  private opened: number[] = [];
  private o: Required<Omit<PageReaderOptions, "listed">> & Pick<PageReaderOptions, "listed">;
  /** upstream calls made, for tests and the health of the budget */
  stats = { rpc: 0, chosen: 0 };
  constructor(o: PageReaderOptions) { this.o = { fetch, now: Date.now, ttlMs: 900, chooseMs: 300_000, maxTokens: 60, newPerMin: 30, idleMs: 10_000, ...o }; }

  /** null = no price to show (no pool deep enough, a read that failed, or too many tokens at once): the page keeps the price servers' */
  async price(mint: string): Promise<PagePriceNow | null> {
    let key: PublicKey;
    try { key = new PublicKey(mint); } catch { return null; }
    if (!(await this.listed(key.toBase58()))) return null;
    const t = this.token(key.toBase58());
    if (!t) return null;
    if (this.o.now() - t.chosenAt >= this.o.chooseMs) { const run = this.choose(t); if (!t.pool) await run; }
    if (!t.pool) return null;
    // the first look also finds what else the price needs: one more read then, and none after
    for (let i = 0; i < 2; i++) {
      await this.refresh(i > 0 || !this.seen.has(t.pool.pool));
      const px = await this.priceFrom(t);
      if (px !== undefined) return px === null ? null : { px, pool: t.pool.pool, dex: t.pool.dex, ageMs: Math.max(0, this.o.now() - this.readAt) };
    }
    return null;
  }

  /** the pool itself, for the stream server (scripts/live-price-server.ts) */
  async poolOf(mint: string): Promise<{ pool: string; dex: DexCode } | null> {
    if (!(await this.listed(mint))) return null;
    const t = this.token(mint);
    if (!t) return null;
    if (this.o.now() - t.chosenAt >= this.o.chooseMs) await this.choose(t);
    return t.pool;
  }

  /** asked before the token takes a place or counts against the new ones of a minute: a stranger's names cost the market tokens nothing */
  private async listed(mint: string): Promise<boolean> { return this.o.listed ? this.o.listed(mint).catch(() => false) : true; }

  private token(mint: string): Token | null {
    const now = this.o.now();
    let t = this.tokens.get(mint);
    if (!t) {
      this.opened = this.opened.filter((x) => now - x < 60_000);
      if (this.opened.length >= this.o.newPerMin) return null; // a visitor can name any mint
      if (this.tokens.size >= this.o.maxTokens) {
        const old = [...this.tokens.values()].sort((a, b) => a.usedAt - b.usedAt)[0]!;
        if (now - old.usedAt < this.o.idleMs) return null;
        this.tokens.delete(old.mint);
      }
      this.opened.push(now);
      this.tokens.set(mint, (t = { mint, pool: null, chosenAt: -Infinity, usedAt: now, choosing: null, deps: [] }));
    }
    t.usedAt = now;
    return t;
  }

  private choose(t: Token): Promise<void> {
    return (t.choosing ??= (async () => {
      try {
        const pairs = await seenPairs(t.mint, this.o.fetch);
        const read = await this.accounts([...pairs.map((p) => p.pool), t.mint, CLOCK_KEY], SLICE), mint = read.get(t.mint);
        const beside = pairs.flatMap((p) => oracleOf(p.pool, read.get(p.pool) ?? null) ?? []);
        if (beside.length) for (const [k, a] of await this.accounts(beside, SLICE)) read.set(k, a);
        if (mint && mint.data.length >= 45) this.mints.set(t.mint, mint.data[44]!);
        const next = pickPagePool(verified(t.mint, pairs, read), t.pool?.pool);
        if (next?.pool !== t.pool?.pool) t.deps = [];
        t.pool = next; t.chosenAt = this.o.now(); this.stats.chosen++;
      } catch {
        t.chosenAt = this.o.now() - this.o.chooseMs + 15_000; // the last choice stays; asked again in 15 s
      } finally { t.choosing = null; }
    })());
  }

  private wanted(): string[] {
    const now = this.o.now(), keys = new Set<string>([SOL_USD_LEG.pool]);
    for (const t of this.tokens.values()) if (t.pool && now - t.usedAt < this.o.idleMs) { keys.add(t.pool.pool); for (const d of t.deps) keys.add(d); }
    return [...keys];
  }

  private refresh(again: boolean): Promise<void> {
    if (this.reading) return this.reading;
    if (!again && this.o.now() - this.readAt < this.o.ttlMs) return Promise.resolve();
    if (this.o.now() - this.failedAt < this.o.ttlMs) return Promise.resolve(); // a node that refuses is not asked again by every visitor at once
    return (this.reading = (async () => {
      try {
        const at = this.o.now(), read = await this.accounts(this.wanted(), SLICE);
        this.seen = read; this.readAt = at;
      } catch { this.seen = new Map(); this.failedAt = this.o.now(); } // no old bytes pass for new ones
      finally { this.reading = null; }
    })());
  }

  private node = 0;
  private movedAt = 0;
  private async ask(body: string): Promise<({ owner: string; data: [string] } | null)[]> {
    const urls = typeof this.o.rpcUrl === "string" ? [this.o.rpcUrl] : this.o.rpcUrl;
    if (this.node && this.o.now() - this.movedAt >= BACK_MS) this.node = 0;
    for (let n = 0; ; n++) {
      const at = (this.node + (n ? 1 : 0)) % urls.length;
      if (n) { this.node = at; this.movedAt = this.o.now(); }
      try {
        this.stats.rpc++;
        const res = await this.o.fetch(urls[at]!, { method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(3_000), cache: "no-store", body });
        if (!res.ok) throw new Error(`rpc: status ${res.status}`);
        const text = await res.text();
        if (text.length > MAX_BYTES) throw new Error("rpc: answer too large");
        const value = (JSON.parse(text) as { result?: { value?: ({ owner: string; data: [string] } | null)[] } }).result?.value;
        if (!Array.isArray(value)) throw new Error("rpc: unexpected answer");
        return value;
      } catch (e) {
        if (n >= urls.length - 1) throw e;
      }
    }
  }

  private async accounts(keys: string[], length: number): Promise<Map<string, Account | null>> {
    const out = new Map<string, Account | null>();
    for (let i = 0; i < keys.length; i += 100) {
      const chunk = keys.slice(i, i + 100);
      const value = await this.ask(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getMultipleAccounts", params: [chunk, { encoding: "base64", commitment: "processed", dataSlice: { offset: 0, length } }] }));
      if (value.length !== chunk.length) throw new Error("rpc: unexpected answer");
      chunk.forEach((k, j) => { const a = value[j]; out.set(k, a ? { owner: a.owner, data: Buffer.from(a.data[0], "base64") } : null); });
    }
    return out;
  }

  /** SOL in dollars from the deepest SOL/USDC pool, in the same read */
  private solUsd(): number | undefined {
    const a = this.seen.get(SOL_USD_LEG.pool);
    if (!a || a.owner !== MORE_PROGRAMS["orca-whirlpool"]) return undefined;
    const d = new Uint8Array(a.data), parsed = parseMore("orca-whirlpool", d), b = priceBperA("orca-whirlpool", d, [], { a: SOL_USD_LEG.baseDecimals, b: SOL_USD_LEG.quoteDecimals });
    const r = b === null ? null : priceOf(parsed, SOL_MINT, b, undefined);
    return r?.ok ? r.usd : undefined;
  }

  private async decimals(mint: string): Promise<number> {
    let d = this.mints.get(mint);
    if (d === undefined) {
      const a = (await this.accounts([mint], 45)).get(mint);
      if (!a || a.data.length < 45) throw new Error("mint not found");
      this.mints.set(mint, (d = a.data[44]!));
    }
    return d;
  }

  /** undefined = an account the price needs has not been read yet; null = no price */
  private async priceFrom(t: Token): Promise<number | null | undefined> {
    const c = t.pool!, account = this.seen.get(c.pool);
    if (account === undefined) return undefined;
    if (account === null) return null;
    const sol = this.solUsd();
    let missing = false;
    const read = (k: string): Account | null => {
      const a = this.seen.get(k);
      if (a === undefined) { missing = true; if (!t.deps.includes(k)) t.deps.push(k); }
      return a ?? null;
    };
    try {
      const more = MORE_OF[c.dex];
      if (more) {
        if (account.owner !== MORE_PROGRAMS[more]) return null;
        const d = new Uint8Array(account.data), parsed = parseMore(more, d), deps = parsed.deps.map((k) => read(k.toBase58()));
        if (missing) return undefined;
        const decs = parsed.decimals ?? { a: await this.decimals(parsed.mintA.toBase58()), b: await this.decimals(parsed.mintB.toBase58()) };
        const b = priceBperA(more, d, deps.map((a) => (a ? new Uint8Array(a.data) : null)), decs);
        const r = b === null ? null : priceOf(parsed, t.mint, b, sol);
        return r?.ok ? r.usd : null;
      }
      const dexType = SDK_OF[c.dex];
      if (!dexType) return null;
      const decimals: DecimalsCache = new Map();
      if (dexType === "pumpswap") decimals.set(c.pool, { base: await this.decimals(t.mint), quote: QUOTES[c.quote].decimals });
      // the reader writes into the bytes it is given (PumpSwap's virtual part): each gets its own copy
      const info = (k: PublicKey) => { const a = read(k.toBase58()); return Promise.resolve(a ? { owner: new PublicKey(a.owner), data: Buffer.from(a.data) } : null); };
      const r = await priceFromAccounts(null as unknown as Connection, { poolAddress: c.pool, dexType, label: t.mint }, decimals, sol === undefined ? undefined : BigInt(Math.round(sol * 1e6)), info);
      if (missing) return undefined;
      const usd = r.usd ?? (r.skipped ? 0 : Number(r.priceE6) / 1e6);
      return usd > 0 ? usd : null;
    } catch { return null; }
  }
}
