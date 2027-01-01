/**
 * What one caller may have read at the outside price source in a minute, whichever of our routes it asks: the chart's own history (/api/chart) and the newest bars of the page's first picture
 * (/api/lean/snapshot?bars=), which ask that history in the site's name. One count for both, in memory, per instance: without it one address could use up the month of the site's own key.
 */
import { callerAllowance } from "./caller-allowance";

/** new mints a minute that one caller may have looked up */
export const coldMints = callerAllowance(20);
/** batches of candles a minute that one caller may have fetched: a chart that is scrolled back takes one at a time */
export const candleReads = callerAllowance(30);
/** of these, for first pictures: nobody opens more markets than this in a minute, and where the two routes run apart from each other this is all that comes on top */
export const EARLY_READS = 6;
const early = callerAllowance(EARLY_READS);
/** a first picture's bars are not in memory: may this caller have them read? It is counted as a look-up and as a batch, as the read can be both */
export const mayReadEarly = (who: string): boolean => early.take(who) && candleReads.take(who) && coldMints.take(who);
/** test seam */
export const __resetChartAllowanceForTest = (): void => { coldMints.reset(); candleReads.reset(); early.reset(); };
