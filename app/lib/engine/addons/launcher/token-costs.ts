import { MAX_SPREAD_BPS, MIN_SPREAD_BPS } from "@/lib/feeds/rules";

/**
 * What a market on a user's token may cost the people who trade it. The programs hold such a market to the limits that protect the pool and other people (price steps, margins of at
 * least 20% and 10%, the funding cap, the size cap: FeedRelay 982, 983), but not to these: anybody can call them without this app and make one with a 10% trading fee, or one that
 * takes nearly the whole margin of a liquidated position. Every market made here has exactly these numbers; one that costs more is not shown.
 */
export const TOKEN_COSTS = { tradeFeeBps: 10n, liqFeeBps: 50n, mmBps: 1_000n, minMm: 1_000n, imBps: 2_000n } as const;
/** the same for its pool: the widest spread that can be chosen here, and the most that crowding adds (views/enable.ts) */
export const POOL_COSTS = { spreadBps: BigInt(MAX_SPREAD_BPS), utilMaxBps: 200n } as const;
export const poolCostsNoMore = (c: { spreadBps: bigint; utilMaxBps: bigint }): boolean => c.spreadBps <= POOL_COSTS.spreadBps && c.utilMaxBps <= POOL_COSTS.utilMaxBps;
/** THE rule for the spread of a token's pool: the form (terms.ts), the opening (views/enable.ts), the list (views/read.ts) and the order (useSeat) all go by it. Null = fine */
export const spreadProblem = (spreadBps: bigint): string | null =>
  spreadBps < BigInt(MIN_SPREAD_BPS) ? `The spread must be at least ${MIN_SPREAD_BPS / 100}%. With less, whoever watches the token's pools takes your liquidity.`
    : spreadBps > POOL_COSTS.spreadBps ? `The spread can be at most ${MAX_SPREAD_BPS / 100}%.` : null;
/** said at an order that opens on a pool that costs more than any made here */
export const COSTS_MORE = "This market charges more than this app allows, so nothing was sent. You can always close and withdraw.";
type Costs = { [K in keyof typeof TOKEN_COSTS]: bigint };
export const costsNoMore = (m: Costs): boolean => (Object.keys(TOKEN_COSTS) as (keyof Costs)[]).every((k) => m[k] <= TOKEN_COSTS[k]);
