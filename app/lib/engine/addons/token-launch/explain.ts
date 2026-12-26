/**
 * What a creator's choices mean in money and in leverage, from the same numbers the launch sends to the programs (views/enable.ts defaultDials) and the program's own split.
 * Pure: the page shows these, and __tests__/engine/addons/launch-explain.test.ts holds them to the app's copy of the program's leverage rule (views/limits.ts).
 */
import { PublicKey } from "@solana/web3.js";
import { defaultDials, type Dials } from "../views/enable";
import { feeParts, type Split } from "../launcher/split";
import { TOKEN_TERMS } from "./terms";

const BPS = 10_000n;
/** the dials a market gets for this cap (none = automatic: up to what the margin allows) */
export const launchDials = (maxLevX100?: bigint): Dials => defaultDials(TOKEN_TERMS, PublicKey.default, maxLevX100 === undefined ? {} : { maxLevX100 });

/** the part of the dials, or of a market's risk account, that says which leverage a liquidity allows */
export interface LeverageTable { lLaunch: bigint; thr: readonly bigint[]; lev: readonly bigint[] }
export interface LeverageStep { /** market liquidity from which it applies, quote atoms */ from: bigint; x100: bigint }
/** the steps a trader's highest leverage takes as the liquidity grows; a step that changes nothing is not listed */
export function leverageSteps(d: LeverageTable): LeverageStep[] {
  const all = [{ from: 0n, x100: d.lLaunch }, ...d.thr.map((from, i) => ({ from, x100: d.lev[i]! }))];
  return all.filter((s, i) => i === 0 || s.x100 > all[i - 1]!.x100);
}
/** the highest leverage for this much liquidity (the market's margin and the program's step-by-step rise apply on chain) */
export const leverageFor = (liquidity: bigint, d: LeverageTable): bigint => leverageSteps(d).reduce((x, s) => (liquidity >= s.from ? s.x100 : x), d.lLaunch);
/**
 * How many steps of 1x lie between the leverage a market opens with and the highest one for this liquidity. Every trade makes one, and so does the keeper on its rounds; the program allows one in
 * `epochSlots` (views/enable.ts), and takes all of them back at once when the liquidity falls under the step (RiskController ratchetTouch; held to the real program in leverage-rise.it.test.ts).
 */
export const stepsUp = (liquidity: bigint, d: LeverageTable): number => Number((leverageFor(liquidity, d) - d.lLaunch + 99n) / 100n);
/** the choices the form offers, lowest first: every step the automatic market can reach */
export const LEVERAGE_CHOICES: bigint[] = leverageSteps(launchDials()).map((s) => s.x100);

export interface OpenMoney {
  /** what the trader pays as spread: it stays in the creator's liquidity */ spread: bigint;
  /** the trader's trading fee */ fee: bigint;
  /** the same fee again, paid by the creator's liquidity: it is the other side of the trade */ poolFee: bigint;
  /** the creator's share of both fees, claimed on My markets */ claim: bigint;
  /** the loss buffer's share of both fees */ buffer: bigint;
  /** the part of both fees that goes into the creator's liquidity */ intoLiquidity: bigint;
  /** spread + claim + that part - the liquidity's own fee: what the creator is ahead before any price move */ net: bigint;
}
/** the money of one trader opening `size` (quote atoms). Closing costs the trader neither spread nor fee. */
export function openMoney(size: bigint, spreadBps: bigint, split: Split): OpenMoney {
  const fee = (size * TOKEN_TERMS.tradeFeeBps) / BPS, both = 2n * fee, spread = (size * spreadBps) / BPS, part = feeParts(split, both, { buffer: true, pool: true });
  return { spread, fee, poolFee: fee, claim: part.creator, buffer: part.buffer, intoLiquidity: part.liquidity, net: spread + part.creator + part.liquidity - fee };
}
