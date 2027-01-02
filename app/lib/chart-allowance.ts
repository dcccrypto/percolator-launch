/**
 * What one caller may have read at the outside price source in a minute: 30 batches of candles and 20 look-ups of a new mint, in memory, per instance. Without it one address could use up the month of
 * the site's own key. Two routes read there: the chart's history (/api/chart) and the newest bars of the page's first picture (/api/lean/snapshot?bars=), which ask that history in the site's name.
 * The host runs them as two functions with a memory each, so the 30 and the 20 are DIVIDED between them: together they are never more, wherever they run.
 */
import { callerAllowance } from "./caller-allowance";

export const READS = 30, LOOKUPS = 20;
/** the part of first pictures: a read of one can be a batch and a look-up. Nobody opens many new markets in a minute, and the chart finds the same bars in memory afterwards */
export const EARLY_READS = 4;
/** new mints a minute that one caller's charts may have looked up */
export const coldMints = callerAllowance(LOOKUPS - EARLY_READS);
/** batches of candles a minute that one caller's charts may have fetched: a chart that is scrolled back takes one at a time */
export const candleReads = callerAllowance(READS - EARLY_READS);
const early = callerAllowance(EARLY_READS);
/** a first picture's bars are not in memory: may this caller have them read? */
export const mayReadEarly = (who: string): boolean => early.take(who);
