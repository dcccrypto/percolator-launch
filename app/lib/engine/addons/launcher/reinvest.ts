/**
 * A creator's fees into the liquidity of their own market: one transaction that sends out what waits in the market (Launcher `Distribute`, to the creator's wallet) and deposits the amount from that wallet.
 * All or nothing. The keeper pays creators from $1 by itself, so most of the money is in the wallet already: the amount is what the market has paid and holds for them, less what was added from here before.
 */
import type { PublicKey } from "@solana/web3.js";
import { mergePlans, EngineRefusal, readAgain, type AddonFlowDeps } from "../context";
import type { EnginePlan } from "../../types";
import { errorCodeOf } from "../../send";
import { MARKET_CLOSED, depositDone, planProvide, planWireSize, readEnableChain, sendDeposit, MAX_TX_BYTES, depositUnclear, REFILL_PENDING, type EnableChain } from "../views/enable";
import { FUNDING_STAYS } from "./token-costs";
import { formatUnits } from "../../units";
import { planClaim, readEarnings, type Earnings, type FeesTo } from "./earnings";

const box = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
const mem = new Map<string, string>();
const get = (k: string): string | null => { try { return box()?.getItem(k) ?? mem.get(k) ?? null; } catch { return mem.get(k) ?? null; } };
const put = (k: string, v: string) => { mem.set(k, v); try { box()?.setItem(k, v); } catch { /* private window */ } };
const toKey = (market: string) => `percolator:fees-to:${market}`, addedKey = (market: string, wallet: string) => `percolator:fees-added:${market}:${wallet}`;
/** what the creator chose at launch. Only this browser knows "liquidity"; a market whose fees go to the buffer says so on chain */
export const rememberFeesTo = (market: string, to: FeesTo): void => put(toKey(market), to);
export const wantsLiquidity = (market: string): boolean => get(toKey(market)) === "liquidity";
/** what this browser has added so far, quote atoms */
export const addedBefore = (market: string, wallet: string): bigint => { const v = get(addedKey(market, wallet)); return v && /^\d{1,20}$/.test(v) ? BigInt(v) : 0n; };

/** less than a cent is not worth a transaction */
export const ADD_FLOOR = 10_000n;
const min = (a: bigint, b: bigint) => (a < b ? a : b);
/** the amount offered: fees paid and waiting that were not added from here yet, and never more than the wallet has with the claim */
export const offeredFees = (e: Pick<Earnings, "claimable" | "claimed">, added: bigint, walletBalance: bigint): bigint => {
  const left = e.claimed + e.claimable - added;
  return left <= 0n ? 0n : min(left, walletBalance + e.claimable);
};

export const PAID_MEANWHILE = "These fees were paid to your wallet a moment before, so nothing was added. Press again to add them.";
export const NOT_YOURS_TO_ADD = "This market's liquidity belongs to another wallet, so nothing was sent.";
export const NO_POOL = "This market has no liquidity now. Add some first, then your fees can go in.";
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

export interface AddFeesArgs { market: PublicKey; record: PublicKey; amount: bigint }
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
  let claims = false;
  const k = [a.market.toBase58(), creator.toBase58()] as const, noteAdded = () => put(addedKey(...k), `${addedBefore(...k) + a.amount}`);
  if (depositUnclear(a.market)) throw new Error(REFILL_PENDING);
  const signature = await sendDeposit(d, a.market, "Adding your fees to the liquidity…", async () => { const p = await planAddFees(d, creator, a, st, e.claimable); claims = p.claims; return p.plan; }).catch((x) => {
    if (claims && (x instanceof EngineRefusal ? x.code : errorCodeOf(x)) === NOTHING_ACCRUED) throw new Error(PAID_MEANWHILE, { cause: x });
    // it may be in: counted as added, so that the page never offers the same fees twice
    if (depositUnclear(a.market)) noteAdded();
    throw x;
  });
  depositDone(a.market); // it is confirmed: the next press is another deposit, not this one again
  noteAdded();
  return { signature, amount: a.amount };
}
