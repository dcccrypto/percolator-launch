/** The order of the insurance funds on /stake, and what waits behind the press under them. Written once: the page and its first picture (../../stake-first.ts) list the same. No imports. */
/** a fund with less than this in it, quote atoms (a cent), waits behind the press */
export const CENT = 10_000n;
/** open markets first, then the most money */
export const byEndedThenMoney = (a: { ended: boolean; money: bigint }, b: { ended: boolean; money: bigint }): number => Number(a.ended) - Number(b.ended) || (b.money > a.money ? 1 : b.money < a.money ? -1 : 0);
