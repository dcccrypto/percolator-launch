/**
 * A creator's fees into the liquidity of their own market: one transaction that sends out what waits in the market (Launcher `Distribute`, to the creator's wallet) and deposits the amount from that wallet.
 * All or nothing. The box offers what waits in the market, which is read from the chain: a deposit that landed took it out, one that did not left it there, so nothing has to be remembered here.
 * The keeper pays creators from $1 by itself; what is in the wallet already goes in by typing an amount.
 */
import type { PublicKey } from "@solana/web3.js";
import { mergePlans, EngineRefusal, readAgain, type AddonFlowDeps } from "../context";
import type { EnginePlan } from "../../types";
import { errorCodeOf } from "../../send";
import { MARKET_CLOSED, depositDone, planProvide, planWireSize, readEnableChain, sendDeposit, MAX_TX_BYTES, type EnableChain } from "../views/enable";
import { FUNDING_STAYS } from "./token-costs";
import { formatUnits } from "../../units";
import { planClaim, readEarnings, type Earnings, type FeesTo } from "./earnings";

const box = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
const mem = new Map<string, string>();
const get = (k: string): string | null => { try { return box()?.getItem(k) ?? mem.get(k) ?? null; } catch { return mem.get(k) ?? null; } };
const put = (k: string, v: string) => { mem.set(k, v); try { box()?.setItem(k, v); } catch { /* private window */ } };
const toKey = (market: string) => `percolator:fees-to:${market}`;
/** what the creator chose at launch. Only this browser knows "liquidity"; a market whose fees go to the buffer says so on chain */
export const rememberFeesTo = (market: string, to: FeesTo): void => put(toKey(market), to);
export const wantsLiquidity = (market: string): boolean => get(toKey(market)) === "liquidity";
/** less than a cent is not worth a transaction */
export const ADD_FLOOR = 10_000n;

export const PAID_MEANWHILE = "These fees were paid to your wallet a moment before, so nothing was added. To add them, type the amount and press again.";
export const NOT_YOURS_TO_ADD = "This market's liquidity belongs to another wallet, so nothing was sent.";
export const NO_POOL = "This market has no liquidity now. Add some first, then your fees can go in.";
export const NOT_WAITING = "These fees no longer wait in the market, so nothing was sent.";
/** Launcher: nothingAccrued */
const NOTHING_ACCRUED = 909;

/** why this amount cannot go in; null = it can */
export function addFeesProblem(st: Pick<EnableChain, "closed" | "stays" | "stage" | "cfg" | "walletBalance">, creator: PublicKey, claimable: bigint, amount: bigint | null): string | null {
  if (st.closed) return MARKET_CLOSED;
  if (st.stays) return FUNDING_STAYS;
  if (!st.cfg || st.stage !== "ready") return NO_POOL;
  if (!st.cfg.lpAuth.equals(creator)) return NOT_YOURS_TO_ADD;
  if (amount === null || amount < ADD_FLOOR) return "Choose an amount of at least $0.01.";
  if (amount > st.walletBalance + claimable) return `Your wallet has ${formatUnits(st.walletBalance + claimable, 6, 2)} USDC with these fees.`;
  return null;
}

/** `filled`: the page filled the amount in, nobody typed it: it goes only while that much still waits in the market */
export interface AddFeesArgs { market: PublicKey; record: PublicKey; amount: bigint; filled?: boolean }
/** what goes out: the claim only when something waits, then the deposit. Exported for the tests against the programs */
export async function planAddFees(d: Pick<AddonFlowDeps, "ctx">, creator: PublicKey, a: AddFeesArgs, st: EnableChain, claimable: bigint): Promise<{ plan: EnginePlan; claims: boolean }> {
  const deposit = await planProvide(d.ctx, { creator, lpPortfolio: st.cfg!.lpPortfolio, lpAmount: a.amount });
  if (claimable <= 0n) return { plan: deposit, claims: false };
  const both = mergePlans("add your fees to the liquidity", await planClaim(d.ctx, { record: a.record, payer: creator }), deposit);
  // three token accounts to make at once can be too much for one transaction: then what is in the wallet goes in alone, if it is enough
  if (planWireSize(both, creator) <= MAX_TX_BYTES) return { plan: both, claims: true };
  if (a.amount > st.walletBalance) throw new Error("Claim your fees first, then add them: both do not fit into one transaction on this market yet.");
  return { plan: deposit, claims: false };
}

/** one press: reads the chain, refuses in words, sends one transaction with one signature */
export async function addFeesFlow(d: AddonFlowDeps, a: AddFeesArgs): Promise<{ signature: string; amount: bigint }> {
  const creator = d.wallet.publicKey;
  const [st, all] = await Promise.all([readAgain(d, () => readEnableChain(d.ctx, a.market, creator)), readAgain(d, () => readEarnings(d.ctx, [a.record]))]);
  const e = all.get(a.market.toBase58());
  if (!e || !e.creator.equals(creator)) throw new Error("This market's fees could not be read, so nothing was sent. Try again in a moment.");
  const problem = addFeesProblem(st, creator, e.claimable, a.amount);
  if (problem) throw new Error(problem);
  if (a.filled && e.claimable < a.amount) throw new Error(NOT_WAITING); // the page's read was behind the chain: it must not come out of the wallet
  let claims = false;
  const signature = await sendDeposit(d, a.market, "Adding your fees to the liquidity…", async () => { const p = await planAddFees(d, creator, a, st, e.claimable); claims = p.claims; return p.plan; }).catch((x) => {
    if (claims && (x instanceof EngineRefusal ? x.code : errorCodeOf(x)) === NOTHING_ACCRUED) throw new Error(PAID_MEANWHILE, { cause: x });
    throw x;
  });
  depositDone(a.market, signature); // it is confirmed: the next press is another deposit, not this one again
  return { signature, amount: a.amount };
}
