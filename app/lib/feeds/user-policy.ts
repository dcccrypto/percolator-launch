/**
 * User-token price feeds: the ONE definition shared by the app's feed registrar and the PushFeed pushers. This file is copied byte for byte into both repos
 * (percolator-launch app/lib/feeds/user-policy.ts, percolator-oracle-keeper src/lean/pushfeed/user-policy.ts); user-policy.golden.json pins the hashes in both.
 *
 * A feed is announced by a compact SPL Memo event in the transaction that creates it, which also names the feed-log address as a read-only account. A pusher finds it with
 * getSignaturesForAddress(feedLogAddress), expands the event to the full source policy and serves the feed only if sha256(JCS(policy)) equals the policyHash the
 * PushFeed program stored on chain (InitFeed is admin-only, so a memo from anyone else can never match). No crypto and no I/O in this file.
 */
export const MEMO_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
/** seeds of the feed-log address: findProgramAddress([FEED_LOG_SEED, set], PushFeed program). Nobody can sign for it; it holds nothing. */
export const FEED_LOG_SEED = "percolator-feed-log";

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
/** short dex code in the memo -> dex name in the policy */
export const DEX_CODES = { wp: "orca-whirlpool", rc: "raydium-cpmm", r4: "raydium-amm-v4", rl: "raydium-clmm", ps: "pumpswap", md: "meteora-dlmm", m2: "meteora-damm-v2" } as const;
export type DexCode = keyof typeof DEX_CODES;
export const QUOTES = { SOL: { mint: SOL_MINT, decimals: 9 }, USDC: { mint: USDC_MINT, decimals: 6 }, USDT: { mint: USDT_MINT, decimals: 6 } } as const;
export type QuoteCode = keyof typeof QUOTES;
/** SOL -> USD leg of every SOL-quoted pool (Orca SOL/USDC, the deepest whirlpool) */
export const SOL_USD_LEG = { dex: "orca-whirlpool", pool: "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", baseMint: SOL_MINT, quoteMint: USDC_MINT, baseDecimals: 9, quoteDecimals: 6 } as const;

export type Tier = "standard" | "thin";
export const FLAGS = ["copycat", "freezable", "mintable", "new", "unverified"] as const;   // sorted: the memo and the policy carry them in this order
export type Flag = (typeof FLAGS)[number];
/** feed price unit: -6 = 1 token, -9 = 1,000 tokens, -12 = 1,000,000 tokens (cheap tokens need the bigger unit or the on-chain price clamp rounds to 0) */
export const UNIT_EXPS = [-6, -9, -12] as const;

export interface FeedEvent {
  pf: 1; op: "feed"; /** feed account */ f: string; /** token mint */ m: string; /** symbol, [A-Za-z0-9]{1,12} */ s: string; /** token decimals */ d: number;
  /** unitExp */ u: number; /** 1-3 pools: [dex code, pool, quote] */ p: [DexCode, string, QuoteCode][]; /** tier */ t: Tier; /** flags, sorted */ g: Flag[];
}
export interface WakeEvent { pf: 1; op: "wake"; f: string }

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const bad = (m: string): never => { throw new Error(`feed event: ${m}`); };
const keysAre = (o: object, want: string[]) => { const k = Object.keys(o).sort().join(); if (k !== [...want].sort().join()) bad(`fields are ${k}`); };

/** strict parse; throws on anything unexpected */
export function parseFeedEvent(raw: unknown): FeedEvent | WakeEvent {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return bad("not an object");
  const e = raw as Record<string, unknown>;
  if (e.pf !== 1) bad("unknown version");
  if (typeof e.f !== "string" || !B58.test(e.f)) bad("bad feed key");
  if (e.op === "wake") { keysAre(e, ["pf", "op", "f"]); return e as unknown as WakeEvent; }
  if (e.op !== "feed") bad("unknown op");
  keysAre(e, ["pf", "op", "f", "m", "s", "d", "u", "p", "t", "g"]);
  if (typeof e.m !== "string" || !B58.test(e.m)) bad("bad mint");
  if (([SOL_MINT, USDC_MINT, USDT_MINT] as unknown[]).includes(e.m)) bad("quote tokens have no user feed");
  if (typeof e.s !== "string" || !/^[A-Za-z0-9]{1,12}$/.test(e.s)) bad("bad symbol");
  if (!Number.isInteger(e.d) || (e.d as number) < 0 || (e.d as number) > 12) bad("bad decimals");
  if (!(UNIT_EXPS as readonly unknown[]).includes(e.u)) bad("bad unit");
  if (e.t !== "standard" && e.t !== "thin") bad("bad tier");
  if (!Array.isArray(e.g) || e.g.some((x) => !(FLAGS as readonly unknown[]).includes(x)) || [...new Set(e.g)].sort().join() !== e.g.join()) bad("bad flags");
  if (!Array.isArray(e.p) || e.p.length < 1 || e.p.length > 3) bad("1 to 3 pools");
  const seen = new Set<string>();
  for (const x of e.p as unknown[]) {
    if (!Array.isArray(x) || x.length !== 3 || !Object.hasOwn(DEX_CODES, String(x[0])) || typeof x[1] !== "string" || !B58.test(x[1]) || !Object.hasOwn(QUOTES, String(x[2]))) bad("bad pool");
    const pool = (x as string[])[1]!;
    if (seen.has(pool) || pool === SOL_USD_LEG.pool) bad("duplicate pool");
    seen.add(pool);
  }
  return e as unknown as FeedEvent;
}

/** the text of a memo instruction, or of the `memo` field of getSignaturesForAddress ("[len] text", several joined with "; "): every feed event in it */
export function feedEventsInMemo(memo: string | null | undefined): (FeedEvent | WakeEvent)[] {
  if (!memo) return [];
  const out: (FeedEvent | WakeEvent)[] = [];
  for (const part of memo.split(/(?:^|; )\[\d+\] /).filter(Boolean)) { try { out.push(parseFeedEvent(JSON.parse(part))); } catch { /* not ours */ } }
  return out;
}
export const memoText = (e: FeedEvent | WakeEvent): string => JSON.stringify(parseFeedEvent(e));

/**
 * The feed's own time limit: a pusher never posts a price further than this from the last on-chain price, per minute since that price was published. Core limits a market's
 * mark per crank, and anyone can crank every slot, so without it a pumped pool reaches the mark as fast as somebody cranks. No limit when the last price is older than
 * MOVE_LIMIT_RESET_SLOTS (a market on it is past its staleness limit: opens are refused until a new price lands).
 */
export const MAX_MOVE_PER_MIN_BPS = 1_000;
export const MOVE_LIMIT_RESET_SLOTS = 1_500;

/** the full source policy of a feed event (deterministic: same event, same bytes, same hash) */
export function expandUserPolicy(e: FeedEvent) {
  parseFeedEvent(e);
  const pools = e.p.map(([dex, pool, quote]) => ({
    kind: "pool" as const, dex: DEX_CODES[dex], pool, baseMint: e.m, quoteMint: QUOTES[quote].mint, baseDecimals: e.d, quoteDecimals: QUOTES[quote].decimals, twapSec: 20, maxAgeSec: 15,
    ...(quote === "SOL" ? { quote: { ...SOL_USD_LEG } } : {}),
  }));
  return {
    class: "longtail" as const, feed: e.f, heartbeatSec: 8, market: `${e.s}-${e.m.slice(0, 8)}`, maxMovePerMinBps: MAX_MOVE_PER_MIN_BPS, maxSpreadBps: 200, minSources: 2, moveBps: 40,
    sources: [...pools, { kind: "jupiter-v3" as const, mint: e.m, maxAgeSec: 15 }],
    token: { flags: [...e.g], mint: e.m, symbol: e.s, tier: e.t }, unitExp: e.u,
  };
}

/** "BONK" / "1000BONK" / "1MBONK": what one unit of the market is */
export const displaySymbol = (symbol: string, unitExp: number): string => (unitExp === -12 ? `1M${symbol}` : unitExp === -9 ? `1000${symbol}` : symbol);
/** smallest unit in which the price is at least 100,000 atoms (so a 99% fall still leaves the 20 bps clamp room to move); null = too cheap for any unit */
export function pickUnitExp(usd: number): (typeof UNIT_EXPS)[number] | null {
  for (const u of UNIT_EXPS) if (usd * 10 ** -u >= 100_000) return u;
  return usd * 1e12 >= 10_000 ? -12 : null;
}
