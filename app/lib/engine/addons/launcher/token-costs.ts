import { MAX_SPREAD_BPS, MIN_SPREAD_BPS } from "@/lib/feeds/rules";

/**
 * What a launched market may cost the people who trade it, whatever its price comes from: a token's pools, or a feed that everybody may use. The programs hold a market to the limits
 * that protect the pool and other people, but not to these: anybody can call them without this app and make one with a 90% margin, a 10% trading fee, or a pool that takes 75% at every
 * trade. Every market made here is inside these numbers. One that is not is no market for the public (views/read.ts, reads.ts), and no order that opens goes out in it (useSeat, rc.ts).
 * The one that asks is `marketCostsMore`: nobody compares these numbers on their own.
 */
export const TOKEN_COSTS = { tradeFeeBps: 10n, liqFeeBps: 50n, mmBps: 1_000n, minMm: 1_000n, imBps: 2_000n } as const;
/** the same for its pool: the widest spread that can be chosen here, and the most the size cost adds (views/enable.ts) */
export const POOL_COSTS = { spreadBps: BigInt(MAX_SPREAD_BPS), utilMaxBps: 200n } as const;
const poolCostsNoMore = (c: { spreadBps: bigint; utilMaxBps: bigint }): boolean => c.spreadBps <= POOL_COSTS.spreadBps && c.utilMaxBps <= POOL_COSTS.utilMaxBps;
/** the most that funding moves in 8 hours, from one side to the other */
export const MAX_FUNDING_BPS = 5n;
/**
 * How long the funding that a trade has set goes on without another trade: about a third of the premium is left after this many slots, 13 to 14 minutes at 216 to 240 ms. Much shorter (300) and one
 * price update of the keeper wipes it, so a crowded side would pay nothing between trades; at this length the rest of one trade costs less than a hundredth of a percent of a position.
 */
export const FUNDING_FADE_SLOTS = 3_600n;
/** Core keeps them in the third and the fourth 16 bits of the funding settings */
const fundingOf = (m: { fundingCfg: bigint }): bigint => (m.fundingCfg >> 32n) & 0xffffn, fadeOf = (m: { fundingCfg: bigint }): bigint => (m.fundingCfg >> 48n) & 0xffffn;
/** does one trade set who pays for longer than in the markets made here, or (0) for good? A market is made once: Core never changes this again */
export const fundingStays = (m: { fundingCfg: bigint }): boolean => fundingOf(m) > 0n && (fadeOf(m) === 0n || fadeOf(m) > FUNDING_FADE_SLOTS);
/** said at an order that opens in one, and where its creator would open it or add liquidity */
export const FUNDING_STAYS = "In this market one trade can set who pays funding for good, so this app opens nothing in it any more. You can always close and send your money to your wallet.";
/** THE rule for the spread that a creator chooses for a token's pool: the form (terms.ts) and the opening (views/enable.ts) go by it. Null = fine */
export const spreadProblem = (spreadBps: bigint): string | null =>
  spreadBps < BigInt(MIN_SPREAD_BPS) ? `The spread must be at least ${MIN_SPREAD_BPS / 100}%. With less, whoever watches the token's pools takes money from your vault.`
    : spreadBps > POOL_COSTS.spreadBps ? `The spread can be at most ${MAX_SPREAD_BPS / 100}%.` : null;
/** said at an order that opens on a pool that costs more than any made here */
export const COSTS_MORE = "This market charges more than this app allows, so nothing was sent. You can always close and send your money to your wallet.";
type Costs = { [K in keyof typeof TOKEN_COSTS]: bigint };
const costsNoMore = (m: Costs): boolean => (Object.keys(TOKEN_COSTS) as (keyof Costs)[]).every((k) => m[k] <= TOKEN_COSTS[k]);
/** THE question, for the market itself and (where it has one, and it was read) for its pool. `null` for a pool that is not there yet */
export const marketCostsMore = (m: Costs & { fundingCfg: bigint }, pool: { spreadBps: bigint; utilMaxBps: bigint } | null): boolean => !costsNoMore(m) || fundingOf(m) > MAX_FUNDING_BPS || fundingStays(m) || (!!pool && !poolCostsNoMore(pool));
/** The same for an order that opens: why it does not go out, null = it may. `listed`: one of the deployment's own markets, whose prices are ours to set; its funding has to fade like any other. Terms that are not read are no terms */
export const UNREAD_TERMS = "This market is still loading. Press again in a moment.";
type Terms = Costs & { fundingCfg: bigint };
export function costBlock(listed: boolean, read: { market?: Partial<Terms>; cfg?: { spreadBps: bigint; utilMaxBps: bigint } } | null | undefined): string | null {
  if (typeof read?.market?.fundingCfg === "bigint" && fundingStays({ fundingCfg: read.market.fundingCfg })) return FUNDING_STAYS;
  if (listed) return null;
  const m = read?.market, whole = !!m && [...Object.keys(TOKEN_COSTS), "fundingCfg"].every((k) => typeof m[k as keyof Terms] === "bigint");
  return (whole && marketCostsMore(m as Terms, null)) || (read?.cfg && !poolCostsNoMore(read.cfg)) ? COSTS_MORE : whole && read?.cfg ? null : UNREAD_TERMS;
}
