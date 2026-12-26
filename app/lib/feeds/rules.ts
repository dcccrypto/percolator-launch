/**
 * Token rules (DESIGN "Token rules"): a pure function over collected facts. Every number is in RULES, keyed by cluster, so mainnet is a config change.
 * Reasons are shown to users as they are, so each carries its numbers.
 */
import { pickUnitExp, type DexCode, type Flag, type QuoteCode, type Tier, FLAGS, SOL_MINT, USDC_MINT, USDT_MINT } from "./user-policy";

export interface RuleConfig {
  minLiquidityUsd: number; standardLiquidityUsd: number; minAgeHours: number; newAgeHours: number; maxDisagreement: number;
  /** a feed is made only from pools with this much on either side: a little above SERVERS_SIDE_USD, so that a small slip after somebody has paid does not leave the feed without a price */
  minQuoteSideUsd: number; oiFraction: number; oiMaxUsd: number; perIpPerHour: number;
  /**
   * From this many starts in a clock hour on, an address that has started one gets no other: a few addresses alone never use up the hour. With 25 an hour, 5 for each address
   * and 12 here it takes 16 addresses instead of 5
   */
  oneEachFrom: number;
  /** the admin key is kept above this: with less, no feed is woken or made, and a quote says so before anybody pays for one */
  minAdminLamports: number;
  /**
   * The hard limit: starts (creations and wakes) per clock hour. The chain keeps it, one ticket address each. A feed without a market is pushed for an hour after its last start, so never
   * more than twice this many feeds without a market are awake, whatever any server or node says.
   */
  globalPerHour: number;
  /** how many of them a wake can get. Waking an old feed is free for whoever asks, a new feed is not: so wakes alone never use up the hour */
  wakesPerHour: number;
  /** and each address gets one of them an hour, from the first one on. The chain keeps that too (deriveCallerMark), so a second server gives no second one */
  oneWakeEach: boolean;
  /** what the pushers can take (USER_FEEDS_MAX; they push feeds with a market first and stop there). Here it only gives an early answer when they are full: it is counted from reads that can be seconds old */
  maxFeeds: number;
}
/** the price servers drop a pool with less than this on either side (percolator-oracle-keeper, user pools) */
export const SERVERS_SIDE_USD = 5_000;
/** a second pool is a source only with at least this share of the first one's depth: a small pool that drifts would stop the feed */
export const SECOND_POOL_SHARE = 0.25;
const BASE: RuleConfig = {
  minLiquidityUsd: 25_000, standardLiquidityUsd: 100_000, minAgeHours: 24, newAgeHours: 7 * 24, maxDisagreement: 0.02,
  minQuoteSideUsd: 5_500, oiFraction: 0.1, oiMaxUsd: 100_000, perIpPerHour: 5, oneEachFrom: 5, globalPerHour: 10, wakesPerHour: 5, oneWakeEach: true, maxFeeds: 200, minAdminLamports: 200_000_000,
};
export const RULES: Record<"devnet" | "mainnet", RuleConfig> = {
  devnet: { ...BASE, globalPerHour: 25, oneEachFrom: 12, wakesPerHour: 12 }, // launch day: at most 50 feeds without a market are awake
  mainnet: { ...BASE, oiFraction: 0.05 }, // proposal; the council sets the mainnet number
};
/** PushFeed MAX_PRICE: a price above this many atoms is never counted on chain */
const MAX_PRICE_ATOMS = 1e12;

export interface PoolFact { dex: DexCode; pool: string; quote: QuoteCode; liquidityUsd: number; quoteSideUsd: number; /** the token's own side in dollars */ tokenSideUsd?: number; priceUsd: number; createdAtMs: number | null }
export interface TokenFacts {
  mint: string; symbol: string; name: string; icon: string | null; holders: number | null;
  /** null = no SPL mint at this address on mainnet */
  spl: { decimals: number; mintable: boolean; freezable: boolean; /** what a Token-2022 extension lets its issuer do to holders, as the end of "This token ..." */ traps?: string[] } | null;
  /** pools whose account passed the on-chain owner + both-mints check */
  pools: PoolFact[];
  jupPriceUsd: number | null; firstPoolMs: number | null; verified: boolean; copycat: boolean; /** share of the supply in the largest wallets, percent (Jupiter); null = not known */ topHoldersPct?: number | null;
  /** the big coin or dollar whose price this token follows (a wrapped or staked one); null or absent = none known */ follows?: string | null;
  /** a lookup about this token failed: nothing can be said about it yet */
  unchecked?: boolean;
  /** ... and only because the server has asked enough for this minute */
  busy?: boolean;
}
export interface Verdict {
  status: "ok" | "refused"; tier: Tier | null; flags: Flag[]; reasons: string[];
  liquidityUsd: number; ageHours: number | null; unitExp: number | null; oiCapUsd: number; pools: PoolFact[];
}

/** no market of a user token goes under this: with less, whoever watches the pools wins almost every jump from the market's liquidity */
export const MIN_SPREAD_BPS = 100, MAX_SPREAD_BPS = 300;
/** a day whose high is more than this far above its low (0.6 = 60 %) */
export const WILD_DAY_SWING = 0.6;
export const WILD_SPREAD_BPS = 200;
/** The spread offered first: the lowest for an ordinary token, more for a young one or a wild day, and whenever one of the two cannot be told. Traders pay it on opening only and it cannot be changed. */
export function proposedSpreadBps(ageHours: number | null, daySwing: number | null, newAgeHours: number): number {
  return ageHours === null || ageHours < newAgeHours || daySwing === null || daySwing > WILD_DAY_SWING + 1e-9 ? WILD_SPREAD_BPS : MIN_SPREAD_BPS;
}
export const usd = (n: number): string => `$${Math.floor(n).toLocaleString("en-US")}`;
const hours = (h: number): string => (h < 1 ? "less than an hour" : h < 2 ? "1 hour" : `${Math.floor(h)} hours`);

/** what a pool's depth counts for: at most twice its smaller side (in a concentrated pool what of it is there everywhere within 25 % of the price: depth.ts), so more of one side adds nothing */
export const counted = (p: Pick<PoolFact, "liquidityUsd" | "quoteSideUsd" | "tokenSideUsd">): number => Math.max(0, Math.min(p.liquidityUsd, 2 * p.quoteSideUsd, 2 * (p.tokenSideUsd ?? Infinity)));
const total = (pools: PoolFact[]): number => pools.reduce((s, p) => s + counted(p), 0);

/** Meteora DLMM: the price is where one bin is, and with next to nothing in that bin anybody moves it for nothing. Whoever filled it can empty it later, and nothing that reads our prices looks into the bins */
const UNREAD: DexCode = "md";

export function judge(f: TokenFacts, cfg: RuleConfig, nowMs: number): Verdict {
  const pools = f.pools.filter((p) => p.dex !== UNREAD);
  const jup = f.jupPriceUsd, priced = jup !== null && jup > 0;
  const gap = (p: PoolFact) => Math.abs(p.priceUsd - jup!) / jup!;
  const close = (p: PoolFact) => !priced || gap(p) <= cfg.maxDisagreement + 1e-9;
  // pools with real money on both sides (the price servers drop any other), deepest first; only those on the price count for the floor, the tier, the cap and the sources
  const backed = pools.filter((p) => Math.min(p.quoteSideUsd, p.tokenSideUsd ?? Infinity) >= cfg.minQuoteSideUsd).sort((a, b) => counted(b) - counted(a));
  const usable = backed.filter(close);
  const liquidityUsd = total(usable);
  // up to 2 pools, deepest first, preferring a second one on another dex: one dex failing must not take both
  const first = usable[0];
  // the pushers post nothing while their sources are further apart than this, so two pools on opposite sides of Jupiter's price are not a pair
  const agree = (a: PoolFact, b: PoolFact) => Math.abs(a.priceUsd - b.priceUsd) <= cfg.maxDisagreement * Math.min(a.priceUsd, b.priceUsd) + 1e-12 * a.priceUsd;
  const others = first ? usable.slice(1).filter((p) => counted(p) >= SECOND_POOL_SHARE * counted(first) && agree(first, p)) : [];
  const second = others.find((p) => p.dex !== first!.dex) ?? others[0];
  const picked = first ? (second ? [first, second] : [first]) : [];
  // A deeper pool that is off the price is a reason to refuse: the feed could be reading the wrong one. Not when the feed's own two pools, which agree with each other and with Jupiter, together
  // hold more than every pool that is off: whoever wants a pushed price in needs as much money as before, and one stranger's pool no longer stops an honest token
  const outweighed = total(picked) > total(backed.filter((p) => !close(p)));
  // the age of the pools picked (of all of them when none can be, to say it too); Jupiter's first pool (which may be a launch curve) only when none of them is dated
  const dated = (picked.length ? picked : pools).flatMap((p) => (p.createdAtMs ? [p.createdAtMs] : []));
  const born = dated.length ? Math.min(...dated) : f.firstPoolMs;
  const ageHours = born === null ? null : Math.max(0, (nowMs - born) / 3_600_000);
  const has: Record<Flag, boolean> = {
    copycat: f.copycat, freezable: !!f.spl?.freezable, mintable: !!f.spl?.mintable,
    new: ageHours !== null && ageHours < cfg.newAgeHours, unverified: !f.verified,
  };
  const out: Verdict = {
    status: "refused", tier: liquidityUsd >= cfg.standardLiquidityUsd ? "standard" : liquidityUsd >= cfg.minLiquidityUsd ? "thin" : null,
    flags: FLAGS.filter((x) => has[x]), reasons: [], /* pools that are off the price are said for what they hold: "depth 0" would be a second, wrong reason */ liquidityUsd: liquidityUsd || total(backed), ageHours, unitExp: null, oiCapUsd: Math.floor(Math.min(liquidityUsd * cfg.oiFraction, cfg.oiMaxUsd)), pools: [],
  };
  const no = (r: string) => { out.reasons.push(r); };
  if (f.unchecked) { out.tier = null; out.flags = []; no(f.busy ? "Checked again in a moment." : "This token could not be checked right now. Try again in a minute."); return out; }
  if (([SOL_MINT, USDC_MINT, USDT_MINT] as string[]).includes(f.mint)) { no("SOL, USDC and USDT are what token prices are measured in, so they cannot get a feed of this kind."); return out; }
  // LONGTAIL-LAUNCH.md: markets here are for tokens without a big-exchange feed. A wrapped or staked big coin is that coin's market again
  if (f.follows) { out.tier = null; no(f.follows === "a dollar" ? `${f.symbol} is made to stay at a dollar, so there is nothing to trade. Pick a token with a price of its own.` : `${f.symbol} follows the price of ${f.follows}, which big exchanges already trade. Markets here are for tokens that no big exchange prices yet: pick another one.`); return out; }
  if (!f.spl) { no("This address is not a token on Solana mainnet. Check that you copied the token's mint address."); return out; }
  if (f.spl.decimals > 12) no(`This token uses ${f.spl.decimals} decimals. A market supports at most 12.`);
  for (const t of f.spl.traps ?? []) no(`This token ${t}. A market on it would not be fair to traders.`);
  // a verified token with such a key (a staked SOL, a dollar) is known to use it for its business; on any other token it is how a rug is pulled
  if (f.spl.mintable && !f.verified) no("Its maker can still print more of this token and sell it into the price. Only verified tokens may keep that right.");
  if (f.spl.freezable && !f.verified) no("Its maker can freeze anybody's tokens, so holders may be unable to sell. Only verified tokens may keep that right.");
  if (!f.pools.length) { no("This token has no pool against SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora, so there is no price to read."); return out; }
  if (!pools.length) { no("This token's only pools are Meteora DLMM pools. Their price can be moved for almost nothing, so a market cannot start from them yet."); return out; }
  const raw = pools.reduce((s, p) => s + p.liquidityUsd, 0), deepest = backed[0];
  const thin = (n: number) => no(`This token's pools hold ${usd(n)}${n < raw ? " that counts (what is there on both sides near the price, at most twice the smaller side)" : ""}. A market needs at least ${usd(cfg.minLiquidityUsd)}, because a thin pool lets one person move the price.${pools.length < f.pools.length ? " Meteora DLMM pools do not count yet." : ""}`);
  if (!deepest) {
    if (raw < cfg.minLiquidityUsd) thin(total(pools));
    else no(`No pool holds at least ${usd(cfg.minQuoteSideUsd)} on each side (the token, and SOL, USDC or USDT) at its price and within 25% of it, so one person could set the price.`);
  } else if (!close(deepest) && !outweighed) no(`The deepest pool and Jupiter disagree on the price by ${(gap(deepest) * 100).toFixed(1)}%. A market needs them within ${cfg.maxDisagreement * 100}%.`);
  else if (liquidityUsd < cfg.minLiquidityUsd) thin(liquidityUsd);
  if (ageHours === null) no(`The age of this token's pools could not be read. A market needs a pool at least ${cfg.minAgeHours} hours old.`);
  else if (ageHours < cfg.minAgeHours) no(`This token's oldest pool is ${hours(ageHours)} old. A market needs at least ${cfg.minAgeHours} hours of trading first.`);
  if (!priced) { no("Jupiter has no price for this token, so the pool price cannot be cross-checked."); return out; }
  const unit = pickUnitExp(jup);
  if (unit === null) no(`One million of this token is worth $${(jup * 1e6).toPrecision(2)}. That is too small for a market to price.`);
  else if (jup * 10 ** -unit > MAX_PRICE_ATOMS) no(`One token is worth ${usd(jup)}, more than a market can price.`);
  out.unitExp = unit;
  if (out.reasons.length) return out;
  out.pools = picked;
  out.status = "ok";
  return out;
}
