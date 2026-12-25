/**
 * What a market on a user's token may cost the people who trade it. The programs hold such a market to the limits that protect the pool and other people (price steps, margins of at
 * least 20% and 10%, the funding cap, the size cap: FeedRelay 982, 983), but not to these: anybody can call them without this app and make one with a 10% trading fee, or one that
 * takes nearly the whole margin of a liquidated position. Every market made here has exactly these numbers; one that costs more is not shown.
 */
export const TOKEN_COSTS = { tradeFeeBps: 10n, liqFeeBps: 50n, mmBps: 1_000n, minMm: 1_000n } as const;
type Costs = { [K in keyof typeof TOKEN_COSTS]: bigint };
export const costsNoMore = (m: Costs): boolean => (Object.keys(TOKEN_COSTS) as (keyof Costs)[]).every((k) => m[k] <= TOKEN_COSTS[k]);
