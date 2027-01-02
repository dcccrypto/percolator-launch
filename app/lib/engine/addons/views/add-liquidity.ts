/**
 * A creator's own money into the liquidity of their running market: the plain deposit that "Add liquidity" on an emptied market sends already (enable.ts planProvide), with the same hold against
 * sending it twice (sendDeposit). The chain is read at the press; anything that does not fit is said, and nothing is sent.
 */
import type { PublicKey } from "@solana/web3.js";
import { readAgain, type AddonFlowDeps } from "../context";
import { FUNDING_STAYS } from "../launcher/token-costs";
import { MARKET_CLOSED, MARKET_CLOSED_FILLED, MIN_LIQUIDITY, depositDone, planProvide, readEnableChain, sendDeposit, type EnableChain } from "./enable";
import { formatUnits } from "../../units";

export const NOT_YOURS = "This market's vault belongs to another wallet, so nothing was sent.";
export const NOT_OPENED = "This market was never opened, so nothing was sent. Finish its launch first.";

/** why this amount cannot go in; null = it can */
export function addLiquidityProblem(st: Pick<EnableChain, "closed" | "stays" | "cfg" | "walletBalance" | "lpEquity">, owner: PublicKey, amount: bigint | null): string | null {
  if (st.closed) return st.lpEquity > 0n ? MARKET_CLOSED_FILLED : MARKET_CLOSED;
  if (st.stays) return FUNDING_STAYS;
  if (!st.cfg) return NOT_OPENED;
  if (!st.cfg.lpAuth.equals(owner)) return NOT_YOURS;
  if (amount === null || amount === 0n) return "Enter an amount";
  if (amount < MIN_LIQUIDITY) return "Add at least $1";
  if (amount > st.walletBalance) return `Your wallet has ${formatUnits(st.walletBalance, 6, 2)} USDC`;
  return null;
}

/** one press: reads the chain, refuses in words, sends one transaction with one signature. `read` is for the tests */
export async function addLiquidityFlow(d: AddonFlowDeps, a: { market: PublicKey; amount: bigint }, read: typeof readEnableChain = readEnableChain): Promise<{ signature: string }> {
  const owner = d.wallet.publicKey, st = await readAgain(d, () => read(d.ctx, a.market, owner));
  const problem = addLiquidityProblem(st, owner, a.amount);
  if (problem) throw new Error(problem);
  const signature = await sendDeposit(d, a.market, "Adding to your vault…", () => planProvide(d.ctx, { creator: owner, lpPortfolio: st.cfg!.lpPortfolio, lpAmount: a.amount }), read);
  depositDone(a.market, signature); // confirmed: the next press is another deposit, not this one again
  return { signature };
}
