/**
 * Token rules (DESIGN "Token rules"): a pure function over collected facts. Every number is in RULES, keyed by cluster, so mainnet is a config change.
 * Reasons are shown to users as they are, so each carries its numbers.
 */
import { byName } from "./by-name";
import { pickUnitExp, type DexCode, type Flag, type QuoteCode, type Tier, FLAGS, SOL_MINT, USDC_MINT, USDT_MINT } from "./user-policy";

export interface RuleConfig {
  minLiquidityUsd: number; standardLiquidityUsd: number; minAgeHours: number; newAgeHours: number; maxDisagreement: number;
  /** a feed is made only from pools with this much on either side: a little above SERVERS_SIDE_USD, so that a small slip after somebody has paid does not spoil the feed */
  minQuoteSideUsd: number; /** a side of a market may always hold this much (test money only); 0 = no floor */ leastCapUsd: number; perIpPerHour: number;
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
  /** what the price servers follow at once (PFP_MAX_TOKENS: 100 and 300 accounts, what their paid provider carries). Their own word goes first where it can be read (places.ts) */
  maxFeeds: number;
  /** and the accounts that all of those together may need a look */
  maxAccounts: number;
  /** a pool counts only when this part of what it holds near its price stays when its largest owner leaves, and this one when the three largest do (owners.ts). Both, or the pool can be emptied */
  stayOne: number; stayThree: number;
  /** a new feed reads so many pools at most. Two until it is settled what one person can do to a feed of three whose deep pool was left behind (council on percolator-oracle-keeper#621, N1) */
  mostPools: 2 | 3;
  /** the pools of by-name.ts pass the owner rule. Devnet only: test money */
  byName: boolean;
}
/**
 * How much of a pool stays without its largest owner, and without the three largest (0 to 1). Burnt and locked for good: always there. What nobody was found for counts as the largest owner's;
 * `seen` = the same without that part, and only there when there is such a part
 */
export interface Part {
  one: number; three: number;
  /** concentrated pools: what the pool counts for without the owner whose leaving costs it most money, as a part of what it counts for now (owners.ts staysNear). Absent = the same part as `one` */
  money?: number;
}
export interface Stays extends Part { seen?: Part }
const moneyStays = (s: Part): number => s.money ?? s.one;
/** so much of it, and it does not matter how large the rest is: no owner to speak of */
const NO_OWNER = 0.9;
/** a pool with less than this on either side is pushed for next to nothing: no feed is made from it, and none is woken on it. (The price servers have no such floor any more: such a pool still prices the markets that are there, with next to no room) */
export const SERVERS_SIDE_USD = 5_000;
/** a second pool is a source only with at least this share of the first one's depth: a small pool that drifts would stop the feed */
export const SECOND_POOL_SHARE = 0.25;
/**
 * and with this part of the age of the oldest pool that could be a source by its depth (a week is enough beside any): anybody can make a pool, and money that has to lie in one for so long is not
 * put there to set one price. Not of the deepest one's age: that one can be the stranger's own, and a day old
 */
export const SECOND_POOL_AGE = 0.5;
const BASE: RuleConfig = {
  minLiquidityUsd: 25_000, standardLiquidityUsd: 100_000, minAgeHours: 24, newAgeHours: 7 * 24, maxDisagreement: 0.02,
  minQuoteSideUsd: 5_500, leastCapUsd: 0, perIpPerHour: 5, oneEachFrom: 5, globalPerHour: 10, wakesPerHour: 5, oneWakeEach: true, maxFeeds: 100, maxAccounts: 300, minAdminLamports: 200_000_000,
  stayOne: 0.5, stayThree: 0.2, mostPools: 2, byName: false,
};
export const RULES: Record<"devnet" | "mainnet", RuleConfig> = {
  devnet: { ...BASE, byName: true, leastCapUsd: 200, globalPerHour: 25, oneEachFrom: 12, wakesPerHour: 12 }, // launch day: at most 50 feeds without a market are awake
  mainnet: BASE,
};
/** PushFeed MAX_PRICE: a price above this many atoms is never counted on chain */
const MAX_PRICE_ATOMS = 1e12;

export interface PoolFact { dex: DexCode; pool: string; quote: QuoteCode; liquidityUsd: number; quoteSideUsd: number; /** the token's own side in dollars */ tokenSideUsd?: number; priceUsd: number; /** dollars for one SOL, USDC or USDT: whichever this pool holds */ quoteUsd?: number; createdAtMs: number | null; /** what a trade in the pool costs, basis points, as the chain says; null = not readable, and the pool is not listed */ feeBp: number | null; /** traded in the last 24 h, dollars */ vol24hUsd?: number; /** who could empty it; absent = not looked at (yet) */ stays?: Stays; /** WE let this pool in by name, whoever owns it (by-name.ts) */ byName?: true }
export interface TokenFacts {
  mint: string; symbol: string; name: string; icon: string | null; holders: number | null;
  /** null = no SPL mint at this address on mainnet */
  spl: { decimals: number; mintable: boolean; freezable: boolean; /** what a Token-2022 extension lets its issuer do to holders, as the end of "This token ..." */ traps?: string[] } | null;
  /** pools whose account passed the on-chain owner + both-mints check */
  pools: PoolFact[];
  jupPriceUsd: number | null; firstPoolMs: number | null; verified: boolean; copycat: boolean; /** share of the supply in the largest wallets, percent (Jupiter); null = not known */ topHoldersPct?: number | null;
  /** the big coin or dollar whose price this token follows (a wrapped or staked one); null or absent = none known */ follows?: string | null;
  /** what was traded today that Jupiter counts as organic, in USD (wash trading left out); null or absent = not known */ organicVolume24hUsd?: number | null;
  /** a lookup about this token failed: nothing can be said about it yet */
  unchecked?: boolean;
  sumShort?: boolean;
  /** ... and only because the server has asked enough for this minute */
  busy?: boolean;
}
export interface Verdict {
  status: "ok" | "refused"; tier: Tier | null; flags: Flag[]; reasons: string[];
  liquidityUsd: number; ageHours: number | null; unitExp: number | null; oiCapUsd: number; /** the test floor decided the cap, not the pools */ testOnly?: true; pools: PoolFact[]; /** all that its floor and its tier are counted over, deepest first */ usable?: PoolFact[];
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

/** what a pool's depth counts for: at most twice its smaller side (in a concentrated pool what of it lies within a quarter of the price: depth.ts), so more of one side adds nothing */
export const counted = (p: Pick<PoolFact, "liquidityUsd" | "quoteSideUsd" | "tokenSideUsd">): number => Math.max(0, Math.min(p.liquidityUsd, 2 * p.quoteSideUsd, 2 * (p.tokenSideUsd ?? Infinity)));
/**
 * One look at a pool on the chain: whose it is, and what lies in it near its price, each side in the pool's own SOL, USDC or USDT (null: it holds none of them). The two belong together: a share of this
 * pool is only ever a share of THIS money, never of what a token service said about the pool at another moment
 */
export interface Look extends Stays { holds: { quoteSide: number; tokenSide: number } | null }
/** what a look has seen takes the place of what the token services said. A pool that nobody described (a running feed's, by its address alone) has only its owners asked for */
export function seenBy(p: PoolFact, { holds, ...stays }: Look): boolean {
  if (p.quoteUsd !== undefined) {
    if (!holds) return false;
    p.quoteSideUsd = holds.quoteSide * p.quoteUsd; p.tokenSideUsd = holds.tokenSide * p.quoteUsd; p.liquidityUsd = p.quoteSideUsd + p.tokenSideUsd;
  }
  p.stays = stays; return true;
}
/** one owner, or three, can empty this pool; false as long as nobody has looked, and of a pool that we let in by name. `least`: dollars that have to be left without the largest */
export const canBeEmptied = (p: PoolFact, cfg: Pick<RuleConfig, "stayOne" | "stayThree">, least = 0): boolean =>
  !p.byName && !!p.stays && (p.stays.one < cfg.stayOne - 1e-9 || p.stays.three < cfg.stayThree - 1e-9 || (Math.min(p.stays.one, moneyStays(p.stays)) < NO_OWNER && counted(p) * moneyStays(p.stays) < least));
/** a share as people read it: rounded down, so that it never shows the number that it fails to reach */
const share = (x: number): string => `${Math.floor(x * 100 + 1e-6)}%`;
/** why, for the pool that a market would have read first */
export function emptiedBy(p: PoolFact, cfg: Pick<RuleConfig, "stayOne" | "stayThree">, least = 0): string {
  // what we have seen would do: it is what we could not see that decides, and that is not said to be anybody's
  const all = p.stays!, s = all.seen ?? all, three = all.three < cfg.stayThree - 1e-9 ? s.three - all.three : 0, one = all.one < cfg.stayOne - 1e-9 ? s.one - all.one : three ? 0 : Math.max(s.one - all.one, moneyStays(s) - moneyStays(all)); /* in a concentrated pool the two can lie at different prices, and the part that is not known differs with them */
  if (!canBeEmptied({ ...p, stays: s }, cfg, least)) return `We could not find out who owns ${Math.min(100, Math.max(1, Math.ceil(100 * Math.max(one, three) - 1e-6)))}% of the pool that this token's price comes from. It may all belong to one person, who could take it out and stop the price, or push it. We cannot call this pool safe, so no market can start from it.`;
  const most = (who: string, stays: number, needs: number) => `${who} most of the pool that this token's price comes from: if they take their money out, ${share(stays) === share(needs) ? `a little under ${share(needs)}` : share(stays)} of it stays. A market needs at least ${share(needs)} to stay, or they could stop its price, or push it.`;
  if (s.one < cfg.stayOne - 1e-9) return most("One owner has", s.one, cfg.stayOne);
  if (s.three < cfg.stayThree - 1e-9) return most("Three owners have", s.three, cfg.stayThree);
  return `If its largest owner takes their money out, the pool that this token's price comes from holds ${usd(counted(p) * moneyStays(s))}. A market needs at least ${usd(least)} to stay, because a thin pool lets one person move the price.`;
}
const total = (pools: PoolFact[]): number => pools.reduce((s, p) => s + counted(p), 0);

/** the price servers' rule for the most that may be open on a side, and their numbers (percolator-oracle-keeper src/lean/price/room.ts; price-golden.json) */
const MOST_USD = 20_000, DEPTH_SHARE = 0.0011, VOLUME_SHARE = 0.0005, FULL_FEE_BP = 25;
/** The depth's part and the day's volume's part, both scaled by the fee, the volume's at most as much as the depth's; never more than $20,000. `depthUsd`: both sides of the pools that have to be moved to move the price, within a quarter of it. `feeBp`: the lowest fee of them; more than 25 bp does not count for more */
export function capOf(depthUsd: number, feeBp: number, dexVol24hUsd: number): number {
  const fee = Math.min(1, feeBp / FULL_FEE_BP), own = DEPTH_SHARE * fee * depthUsd, n = own + Math.min(own, VOLUME_SHARE * fee * dexVol24hUsd);
  return n > 0 && Number.isFinite(n) ? Math.min(MOST_USD, n) : 0;
}
/** the orders feed takes no opening under this (its OF_MIN_USD) */
export const SMALLEST_ORDER_USD = 5;
/** the least cap that still holds that order: a market takes nine tenths of its feed's cap in contracts (token-launch/terms.ts CAP_SHARE_BPS) */
export const LEAST_MARKET_CAP_USD = 6;
export const TOO_LITTLE = `Too little of this token is held and traded in its pools: even the smallest order, $${SMALLEST_ORDER_USD}, would be too much.`;
/** the check itself did not come to an end: nothing is said about the token, and it can be asked again (refusal.ts) */
export const NOT_YET = "Not checked yet. Pick it, and it is checked at once.", NOT_CHECKED = "This token could not be checked right now. Try again in a minute.";
export const FEE_UNREAD = "The trading fee of this token's pools could not be read. Try again later.", AGE_UNREAD = "The age of this token's pools could not be read. Try again later.";
/** what a side of a market on these listed pools may hold, whole dollars */
export function capFor(pools: PoolFact[], cfg: Pick<RuleConfig, "leastCapUsd">): { oiCapUsd: number; testOnly?: true } {
  const listed = pools.flatMap((p) => (p.feeBp === null ? [] : [{ p, fee: p.feeBp }]));
  if (!listed.length) return { oiCapUsd: 0 };
  // the price of three is the middle one: whoever moves the two with the least depth moves it, so only those two count, and no volume does: the deepest can be emptied, and what was traded in it today would then seem theirs. Two agree or say nothing, so both have to be moved
  const deep = listed.map((x) => counted(x.p)).sort((a, b) => a - b), sum = (l: number[]) => l.reduce((n, x) => n + x, 0), moved = sum(deep.slice(0, Math.floor(deep.length / 2) + 1));
  const raw = capOf(moved, Math.min(...listed.map((x) => x.fee)), deep.length < 3 ? sum(listed.map((x) => x.p.vol24hUsd ?? 0)) : 0);
  return raw < cfg.leastCapUsd ? { oiCapUsd: cfg.leastCapUsd, testOnly: true } : { oiCapUsd: Math.floor(raw) };
}

/** Meteora DLMM: the price is where one bin is, and with next to nothing in that bin anybody moves it for nothing. Whoever filled it can empty it later, and nothing that reads our prices looks into the bins */
const UNREAD: DexCode = "md";

/** two prices that the price servers would not take together */
export const apart = (a: number, b: number, most: number): boolean => Math.abs(a - b) > most * Math.min(a, b) + 1e-12 * a;

/**
 * Where a token's own pools stand. The price is the one of those pools that say different things that holds the most money (the deeper on a tie). No price from outside decides it, as none does on
 * the price servers. `backed`: the pools with real money on both sides, deepest first; `aged`: the old enough of them, as soon as one is
 */
export function ownPrice(pools: PoolFact[], cfg: Pick<RuleConfig, "maxDisagreement" | "minQuoteSideUsd" | "minAgeHours">, nowMs: number) {
  const agree = (a: PoolFact, b: PoolFact) => !apart(a.priceUsd, b.priceUsd, cfg.maxDisagreement);
  // pools with real money on both sides (any other is pushed for next to nothing), deepest first
  const backed = pools.filter((p) => Math.min(p.quoteSideUsd, p.tokenSideUsd ?? Infinity) >= cfg.minQuoteSideUsd).sort((a, b) => counted(b) - counted(a));
  // each of them old enough itself, as soon as one is: a pool made a minute ago would stay a source of this price for good, and its maker could take it off the price
  const old = (p: PoolFact) => p.createdAtMs !== null && nowMs - p.createdAtMs >= cfg.minAgeHours * 3_600_000;
  const aged = backed.some(old) ? backed.filter(old) : backed;
  const readable = aged.filter((p) => p.feeBp !== null), held = (a: PoolFact) => total(aged.filter((p) => agree(a, p)));
  const ref = (readable.length ? readable : aged).reduce<PoolFact | undefined>((best, p) => (best && held(best) >= held(p) ? best : p), undefined);
  return { backed, aged, old, agree, ref };
}

/**
 * the pools whose owners have to be looked at before a yes counts: those it would read, and then one after the other the rest that its floor or its tier rests on, until enough of them is known to stay
 */
export function unlooked(v: Verdict, cfg: Pick<RuleConfig, "minLiquidityUsd" | "standardLiquidityUsd">): PoolFact[] {
  if (v.status !== "ok") return []; const open = (p: PoolFact) => !p.stays && !p.byName, read = v.pools.filter(open); if (read.length) return read;
  return total((v.usable ?? []).filter((p) => !open(p))) >= (v.tier === "standard" ? cfg.standardLiquidityUsd : cfg.minLiquidityUsd) ? [] : (v.usable ?? []).filter(open).slice(0, 1);
}

export function judge(f: TokenFacts, cfg: RuleConfig, nowMs: number): Verdict {
  const pools = f.pools.filter((p) => p.dex !== UNREAD).map((p) => (cfg.byName && byName(f.mint, p.pool) ? { ...p, byName: true as const } : p));
  // only pools on the token's own price and old enough count for the floor, the tier, the cap and the sources
  const { backed, aged, old, agree, ref } = ownPrice(pools, cfg, nowMs);
  const onPrice = (p: PoolFact) => !!ref && agree(ref, p);
  const onIt = aged.filter(onPrice), usable = onIt.filter((p) => !canBeEmptied(p, cfg, cfg.minLiquidityUsd));
  const liquidityUsd = total(usable);
  // the listed pools. The servers want two to agree all the time, and take the middle one of three: so three when there are three (and `mostPools` allows it), and one deep pool rather than two
  const listable = usable.filter((p) => p.feeBp !== null), first = listable[0];
  // two pools on opposite sides of the reference are not a pair
  const ageOf = (p: PoolFact) => (p.createdAtMs === null ? 0 : (nowMs - p.createdAtMs) / 3_600_000), deep = first ? listable.filter((p) => counted(p) >= SECOND_POOL_SHARE * counted(first) && agree(first, p)) : [];
  const settled = Math.min(cfg.newAgeHours, SECOND_POOL_AGE * Math.max(0, ...deep.map(ageOf))), others = deep.filter((p) => p !== first && ageOf(p) >= settled);
  const second = others.find((p) => p.dex !== first!.dex) ?? others[0];
  // Of three the servers take the middle price, so two pools of one stranger would decide it. They count only with at least as much money as the first pool: then it is no cheaper than pushing that one
  const rest = others.filter((p) => p !== second && counted(p) + counted(second!) >= counted(first!)), third = cfg.mostPools < 3 ? undefined : rest.find((p) => p.dex !== first!.dex && p.dex !== second!.dex) ?? rest[0];
  const off = total(backed.filter((p) => !onPrice(p)));
  // alone only if it passes by itself what two would have to: old enough, and more than every pool that is off the price
  const alone = !!first && counted(first) >= cfg.standardLiquidityUsd && counted(first) > off && old(first);
  const picked = !first ? [] : third ? [first, second!, third] : second && !alone ? [first, second] : [first];
  // age and weight are judged on the first two, so that a third pool lets nothing in that two would not
  const checked = picked.slice(0, 2);
  // A deeper pool that is off the price is a reason to refuse: the feed could be reading the wrong one. Not when the feed's own two pools, which agree with each other, together hold more than
  // every pool that is off: whoever wants a pushed price in needs as much money as before, and one stranger's pool does not stop an honest token
  const outweighed = total(checked) > off;
  // the age of the pools picked (of all of them when none can be, to say it too); Jupiter's first pool (which may be a launch curve) only when none of them is dated
  const dated = (checked.length ? checked : pools).flatMap((p) => (p.createdAtMs ? [p.createdAtMs] : []));
  const born = dated.length ? Math.min(...dated) : f.firstPoolMs;
  const ageHours = born === null ? null : Math.max(0, (nowMs - born) / 3_600_000);
  const has: Record<Flag, boolean> = {
    copycat: f.copycat, freezable: !!f.spl?.freezable, mintable: !!f.spl?.mintable,
    new: ageHours !== null && ageHours < cfg.newAgeHours, unverified: !f.verified,
  };
  const out: Verdict = {
    status: "refused", tier: liquidityUsd >= cfg.standardLiquidityUsd ? "standard" : liquidityUsd >= cfg.minLiquidityUsd ? "thin" : null,
    flags: FLAGS.filter((x) => has[x]), reasons: [], /* pools that are off the price are said for what they hold: "depth 0" would be a second, wrong reason */ liquidityUsd: liquidityUsd || total(backed), ageHours, unitExp: null, ...capFor(picked, cfg), pools: [],
  };
  const no = (r: string) => { out.reasons.push(r); };
  if (f.unchecked) { out.tier = null; out.flags = []; no(f.busy ? NOT_YET : NOT_CHECKED); return out; }
  if (([SOL_MINT, USDC_MINT, USDT_MINT] as string[]).includes(f.mint)) { no("Prices here are measured in SOL, USDC and USDT, so these three have no market of their own."); return out; }
  // LONGTAIL-LAUNCH.md: markets here are for tokens without a big-exchange feed. A wrapped or staked big coin is that coin's market again
  if (f.follows) { out.tier = null; no(f.follows === "a dollar" ? `${f.symbol} always stays near one dollar, so there is nothing to trade.` : `${f.symbol} follows the price of ${f.follows}. Markets here are for tokens with a price of their own.`); return out; }
  if (!f.spl) { no("This address is not a token on Solana Mainnet. Check that you copied the token's mint address."); return out; }
  if (f.spl.decimals > 12) no(`This token has ${f.spl.decimals} decimals. A market takes at most 12.`);
  for (const t of f.spl.traps ?? []) no(`This token ${t}. That would not be fair to traders.`);
  // a verified token with such a key (a staked SOL, a dollar) is known to use it for its business; on any other token it is how a rug is pulled
  if (f.spl.mintable && !f.verified) no("Its maker can still make more of this token and sell it. Only verified tokens may keep that right.");
  if (f.spl.freezable && !f.verified) no("Its maker can freeze anybody's tokens, so nobody could sell them. Only verified tokens may keep that right.");
  if (!f.pools.length) { no("There is no pool to read its price from. It needs one with SOL, USDC or USDT on Orca, Raydium, PumpSwap or Meteora."); return out; }
  if (!pools.length) { no("This token only has Meteora DLMM pools. Their price is too easy to move."); return out; }
  const raw = pools.reduce((s, p) => s + p.liquidityUsd, 0), deepest = backed[0];
  const thin = (n: number) => no(`${n < raw ? `Only ${usd(n)} of the ${usd(raw)} in this token's pools counts: what is there on both sides, near the price.` : `This token's pools hold only ${usd(n)}.`} A market needs at least ${usd(cfg.minLiquidityUsd)}.${pools.length < f.pools.length ? " Meteora DLMM pools do not count yet." : ""}`);
  const emptied = onIt[0] && !usable.includes(onIt[0]) ? onIt[0] : undefined;
  if (emptied && (!usable.length || liquidityUsd < cfg.minLiquidityUsd)) no(emptiedBy(emptied, cfg, cfg.minLiquidityUsd));
  else if (!deepest) {
    if (raw < cfg.minLiquidityUsd) thin(total(pools));
    else no(`No pool holds at least ${usd(cfg.minQuoteSideUsd)} on each side near the price, so one person could move it.`);
  } else if (!onPrice(deepest) && !outweighed) no(`This token's pools show different prices: the largest is ${((Math.abs(deepest.priceUsd - ref!.priceUsd) / ref!.priceUsd) * 100).toFixed(1)}% away from the others. They have to be within ${cfg.maxDisagreement * 100}%. Try again when they agree.`);
  else if (liquidityUsd < cfg.minLiquidityUsd) thin(liquidityUsd);
  if (usable.length && !first) no(FEE_UNREAD);
  if (ageHours === null) no(AGE_UNREAD);
  else if (ageHours < cfg.minAgeHours) no(`This token is too new. Its oldest pool is ${hours(ageHours)} old; a market needs at least ${cfg.minAgeHours} hours, so it is old enough in ${cfg.minAgeHours - ageHours < 1 ? "less than an hour" : `about ${Math.round(cfg.minAgeHours - ageHours)} h`}.`);
  // what the market starts at: its own first pool's price (none: a reason above says why)
  const price = picked[0]?.priceUsd ?? ref?.priceUsd;
  if (price === undefined) return out;
  const unit = pickUnitExp(price);
  if (unit === null) no(`This token's price is too small for a market: a million of them are worth $${(price * 1e6).toPrecision(2)}.`);
  else if (price * 10 ** -unit > MAX_PRICE_ATOMS) no(`This token's price is too high for a market: one is worth ${usd(price)}.`);
  out.unitExp = unit;
  if (!out.reasons.length && out.oiCapUsd < LEAST_MARKET_CAP_USD) no(TOO_LITTLE);
  if (out.reasons.length) return out;
  out.pools = picked; out.usable = usable;
  out.status = "ok";
  return out;
}
