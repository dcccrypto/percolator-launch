/**
 * Opening a launched market for trading: its risk controller and its first liquidity, in ONE transaction and one wallet prompt.
 *   prepare the controller's address, create the LP portfolio (owned by the controller), InitRisk, Core Deposit.
 * The network allows one controller per market and creator (its address is made from the two), so a second press, a second tab or a second device fails as a whole:
 * the liquidity cannot go in twice. What is missing is always read from the chain, never from what the page remembers.
 * A plain deposit has no such protection, so it is never what "open" falls back to: only a press on "Add liquidity" of a market shown as emptied (`refill`) sends one.
 * The creator chooses the liquidity, the spread and the top leverage; the three authorities (risk, LP withdrawal, report key) are the creator's wallet.
 * `validateEnable` mirrors InitRisk's checks only to name a refusal before a prompt; the program stays the authority.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, SYSVAR_CLOCK_PUBKEY, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PORTFOLIO_SIZE, STATUS, parseMarket, parsePortfolio, companions } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { readAgain, runPlan, EngineRefusal } from "../context";
import { plainRcSetupRefusal } from "./rc";
import type { EnginePlan } from "../../types";
import { stillUnlocked } from "./programs-now";
import { endedIn } from "./pool-end";
import { clockSecs, lockDate, lockOf } from "./lock";
import { PlanRefusal } from "./lp-withdraw";
import { discoverRiskCfg, RC_CFG_SIZE, vaultNow } from "./rc";
import { rentFor } from "../../rent";
import { priceNow, relayRootOf } from "../token-launch/plans";
import { isRefusedAfterSigning } from "@/lib/error-text";
import { atomicSendMayHaveBroadcast, isNotBroadcast, markNotBroadcast } from "@/lib/tx";
import { orUndefined } from "../../within";
import { formatUnits } from "../../units";
import { MIN_SPREAD_BPS } from "@/lib/feeds/rules";
import { FUNDING_STAYS, POOL_COSTS, fundingStays, spreadProblem } from "../launcher/token-costs";

const { riskController: RC } = companions;
type RiskCfg = companions.riskController.RiskCfg;
export type Dials = companions.riskController.Dials;

/** the packet limit a wallet-signed transaction must fit (sendTx adds heap frame + CU limit + CU price in front) */
export const MAX_TX_BYTES = 1232;
/** the creator's LP deposit offered by default, in quote atoms (1,000 USDC) */
export const DEFAULT_LP_DEPOSIT = 1_000_000_000n;

export interface MarketMargins { imBps: bigint; mmBps: bigint; tradeFeeBps: bigint; /** the market's minimum margin per position */ minMm?: bigint; markPrice?: bigint; /** the largest step of its price: that says whether it is a token's market */ maxMoveBps?: bigint }
/** a market on a token's own price: its pool has limits of its own (token-costs.ts) */
const ofToken = (m: MarketMargins): boolean => m.maxMoveBps !== undefined && RC.isUserMarket({ maxMoveBps: m.maxMoveBps });
export interface EnableChoices { spreadBps?: bigint; maxLevX100?: bigint }
const min = (a: bigint, b: bigint) => (a < b ? a : b);
const max = (a: bigint, b: bigint) => (a > b ? a : b);

/** lTier as InitRisk computes it (x100: 1000 = 10x) */
export const lTierOf = (imBps: bigint): bigint => (imBps > 0n ? 1_000_000n / imBps : 0n);

/** The largest trade fee a market can carry and still be enabled under RC option B (InitRisk / SetDials need 2 * fee <= spread, and spread + util < im - mm; Core fixes the fee at CreateMarket, so it cannot be fixed later). With util 0: floor((im - mm - 1) / 2). 0 = no fee works. */
export const maxTradeFeeFor = (imBps: bigint, mmBps: bigint): bigint => (imBps > mmBps ? (imBps - mmBps - 1n) / 2n : 0n);

/** the journey's dials scaled to the market; every authority = `who` (the creator). A top leverage the creator chose is kept as is, so `validateEnable` can name it when the market's margin does not allow it. */
export function defaultDials(m: MarketMargins, who: PublicKey, c: EnableChoices = {}): Dials {
  const lTier = lTierOf(m.imBps);
  const l3 = c.maxLevX100 ?? min(1000n, lTier), l2 = min(600n, l3), l1 = min(300n, l2), launch = min(200n, l1);
  const budget = m.imBps > m.mmBps ? m.imBps - m.mmBps - 1n : 0n; // spread + util must stay strictly below im - mm
  // RC option B: spread >= 2 * the market's trade fee (the fee is fixed at CreateMarket, so the spread is what moves). Raised to 2 * fee when the usual spread is below it, kept below the gap (budget);
  // a fee too high for the gap leaves spread = budget and `validateEnable` names it. A spread the creator typed is kept as typed so a too-low one is named, not silently changed.
  const spread = c.spreadBps ?? min(budget, max(ofToken(m) ? BigInt(MIN_SPREAD_BPS) : min(20n, budget / 11n), 2n * m.tradeFeeBps));
  const util = spread < budget ? min(200n, budget - spread) : 0n;
  const lam = m.imBps + m.tradeFeeBps > 0n ? min(10_000n, 100_000_000n / (m.imBps + m.tradeFeeBps)) : 10_000n;
  return {
    lambdaBps: lam > 0n ? lam : 1n, kinkBps: 5_000n, utilMaxBps: util, spreadBps: spread, lLaunch: launch,
    thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [l1, l2, l3],
    epochSlots: 12n, minAgeSlots: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, venueMode: 0, attMaxTier: 1,
    riskAuth: who, lpAuth: who, riskKey: who,
  };
}

export interface EnableRefusal { name: string; text: string }
const usdc = (a: bigint) => `${formatUnits(a, 6, 2)} USDC`;

/** InitRisk's own checks (dialsOk + epoch + pad + LP authority), named; plus the amounts the wallet must hold. Empty = nothing the program would refuse on these inputs. */
export function validateEnable(a: { market: MarketMargins; dials: Dials; lpAmount: bigint; walletBalance: bigint }): EnableRefusal[] {
  const out: EnableRefusal[] = [], d = a.dials, m = a.market, r = (name: string, text: string) => out.push({ name, text });
  if (!(m.imBps > 0n && m.imBps <= 10_000n)) { r("marketMarginRange", "This market's initial margin is outside 0-100%, so a risk controller cannot be set up for it."); return out; }
  const lTier = lTierOf(m.imBps);
  if (!RC.tieOk(d.lambdaBps, m.imBps, m.tradeFeeBps)) r("lambdaTie", "The vault's scale is too large for this market's margin and fee (it must stay within the market's margin plus fee).");
  if (d.lambdaBps < 1n) r("lambdaRange", "The vault's scale must be at least 1.");
  if (d.kinkBps >= 10_000n) r("kinkRange", "The size cost must start below 100% of a side's room.");
  if (d.utilMaxBps > 2000n) r("utilRange", "The size cost can be at most 20%.");
  if (m.imBps <= m.mmBps) r("marginOrder", "This market's initial margin must be above its maintenance margin.");
  else if (d.spreadBps + d.utilMaxBps >= m.imBps - m.mmBps) r("spreadTooWide", `The spread plus the size cost (${Number(d.spreadBps + d.utilMaxBps) / 100}%) must stay below the gap between this market's initial and maintenance margin (${Number(m.imBps - m.mmBps) / 100}%).`);
  if (m.imBps > m.mmBps && 2n * m.tradeFeeBps > m.imBps - m.mmBps - 1n) r("feeTooHighForMargin", `This market's trading fee (${Number(m.tradeFeeBps) / 100}%) is too high for the gap between its initial and maintenance margin (${Number(m.imBps - m.mmBps) / 100}%): the spread must be at least twice the fee and stay below that gap, so trading cannot be enabled on this market. A new market needs a fee of at most ${Number(maxTradeFeeFor(m.imBps, m.mmBps)) / 100}%.`);
  else if (2n * m.tradeFeeBps > d.spreadBps) r("spreadBelowFee", `The spread must be at least twice the market's trading fee: at least ${Number(2n * m.tradeFeeBps) / 100}% (the fee is ${Number(m.tradeFeeBps) / 100}%).`);
  const wide = ofToken(m) || d.spreadBps > POOL_COSTS.spreadBps ? spreadProblem(d.spreadBps) : null; if (wide) r("spreadOfToken", wide); // a pool that costs more is not shown to anybody, whatever its market follows
  if (d.utilMaxBps > POOL_COSTS.utilMaxBps) r("utilOfToken", `The size cost can be at most ${Number(POOL_COSTS.utilMaxBps) / 100}%.`);
  if (d.lLaunch < 100n || d.lLaunch > lTier || d.lLaunch > d.lev[0]) r("launchLeverageRange", `The starting leverage must be at least 1x and no more than the first leverage tier and the market's own limit (${Number(lTier) / 100}x).`);
  if (!(d.thr[0] >= 1n && d.thr[0] < d.thr[1] && d.thr[1] < d.thr[2])) r("thresholdsOrder", "The size thresholds must rise: small below medium below large.");
  if (!(d.lev[0] <= d.lev[1] && d.lev[1] <= d.lev[2])) r("leverageTiersOrder", "The leverage tiers must not fall as the market grows.");
  if (d.lev[2] > lTier) r("leverageAboveMarketLimit", `The top leverage (${Number(d.lev[2]) / 100}x) is above what this market's margin allows (${Number(lTier) / 100}x).`);
  if (!(d.epochSlots >= 1n && d.epochSlots <= 216_000n) || d.venueMode > 1 || d.attMaxTier > 3) r("epochRange", "The leverage epoch must be between 1 and 216,000 slots.");
  if (d.padBps !== undefined && d.padBps !== 0n && (d.padBps < RC.PAD_MIN || d.padBps > RC.PAD_MAX)) r("padRange", `The stress pad must be between ${RC.PAD_MIN} and ${RC.PAD_MAX} bps.`);
  if (d.lpAuth.equals(PublicKey.default)) r("lpAuthZero", "The LP authority must be a real wallet: with none, the vault could never be withdrawn.");
  if (a.lpAmount <= 0n) r("lpAmountZero", "Choose how much to put in your vault: it must be above zero.");
  else if (a.lpAmount < MIN_LIQUIDITY) r("lpAmountLow", `Add at least ${usdc(MIN_LIQUIDITY)} to the vault.`);
  else if (a.walletBalance < a.lpAmount) r("walletBalanceLow", `Providing ${usdc(a.lpAmount)} needs that much in this wallet; it holds ${usdc(a.walletBalance)}.`);
  return out;
}

// ------------------------------------------------------------------ state
export type TradingStage = "no-risk" | "no-liquidity" | "ready";
export interface TradingState {
  stage: TradingStage;
  /** the vault's money once it is settled (rc.ts vaultNow), quote atoms */
  lpEquity: bigint;
  /** the market owes the LP a gain on top of it: money of the LP also with an equity of 0 */
  lpGain?: boolean;
  /** who may withdraw the LP's money (the cfg's lpAuth); null before InitRisk */
  lpAuth: PublicKey | null;
}
/** less than this is no liquidity: anybody can send dust to a market's liquidity account, and dust must not make an emptied market read as open */
export const MIN_LIQUIDITY = 1_000_000n; // 1 USDC
export const tradingStateOf = (a: { cfg: Pick<RiskCfg, "lpAuth"> | null; lpEquity: bigint; lpGain?: boolean }): TradingState =>
  !a.cfg ? { stage: "no-risk", lpEquity: 0n, lpAuth: null } : { stage: a.lpEquity >= MIN_LIQUIDITY ? "ready" : "no-liquidity", lpEquity: a.lpEquity, ...(a.lpGain ? { lpGain: true } : {}), lpAuth: a.cfg.lpAuth };
/** why Buy / Sell are off (null = on). `undefined` = a market that has no setup of ours to wait for (base deployment markets). */
export const tradeBlockReason = (t: TradingState | null | undefined): string | null => (!t || t.stage === "ready" ? null : t.stage === "no-risk" ? "This market is not open for trading yet." : "This market's vault is empty right now.");
export const stageLine = (t: TradingState, /** nobody opens there again, also with money in the vault (market-order.ts isOver) */ closed = false): string => {
  switch (t.stage) {
    case "no-risk": return closed ? "This market has closed" : "Not open yet";
    case "no-liquidity": return closed ? "This market has closed, and its vault is empty" : "Empty vault: add to it to open the market again";
    case "ready": return `${closed ? "This market has closed" : "Open"}. Vault ${usdc(t.lpEquity)}`;
  }
};

// ------------------------------------------------------------------ plans
const rcProgram = (ctx: AddonsContext) => { const p = ctx.dep.risk?.program; if (!p) throw new Error("no RiskController program in this deployment"); return p; };
const depositIxs = (ctx: AddonsContext, creator: PublicKey, portfolio: PublicKey, amount: bigint) =>
  ctx.lean.client.deposit({ portfolio, depositor: creator, sourceToken: getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, creator), amount });

/**
 * Open the market: the controller and the first liquidity, all or nothing. It can land once per market (InitRisk refuses a second time and takes the whole transaction with it).
 * `record`: the market's launch record, which proves the creator (1039 without it on a launched market). Signers: the creator and the fresh LP account.
 */
export async function planOpen(ctx: AddonsContext, a: { creator: PublicKey; market: PublicKey; dials: Dials; lpAmount: bigint; record?: PublicKey | null; /** goes in front, in the same transaction: when it is refused no money moves */ before?: TransactionInstruction[]; /** the creator was shown the words of a vault without the lock (programs-now.ts) */ saidUnlocked?: boolean }): Promise<EnginePlan> {
  // asked once more where the vault is made, before anything of it is signed
  const changed = a.saidUnlocked ? await stillUnlocked(ctx) : null;
  if (changed) throw new PlanRefusal(changed);
  const prog = rcProgram(ctx), p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex, lp = Keypair.generate();
  const [cfg] = RC.deriveRiskCfg(prog, a.market, a.creator), [rcPda, bump] = RC.deriveRcPda(prog, cfg);
  const [cfgRent, lpRent, deposit] = await Promise.all([rentFor(ctx.conn, RC_CFG_SIZE), rentFor(ctx.conn, PORTFOLIO_SIZE), depositIxs(ctx, a.creator, lp.publicKey, a.lpAmount)]);
  return {
    label: "open the market", signers: [lp], created: cfg,
    instructions: [
      ...(a.before ?? []),
      ...RC.prepareCfgIxs(prog, { market: a.market, creator: a.creator, payer: a.creator, lamports: cfgRent }),
      SystemProgram.createAccount({ fromPubkey: a.creator, newAccountPubkey: lp.publicKey, lamports: lpRent, space: PORTFOLIO_SIZE, programId: p }),
      RC.initRisk(prog, { cfg, payer: a.creator, percolator: p, dex, market: a.market, lpPortfolio: lp.publicKey, rcPda, bump, dials: a.dials, ...(a.record ? { launcherRecord: a.record } : {}) }),
      ...deposit,
    ],
  };
}

/** more liquidity for a market whose controller exists */
export const planProvide = async (ctx: AddonsContext, a: { creator: PublicKey; lpPortfolio: PublicKey; lpAmount: bigint }): Promise<EnginePlan> =>
  ({ label: "add to your vault", signers: [], instructions: await depositIxs(ctx, a.creator, a.lpPortfolio, a.lpAmount) });

/** the wire size of a signed transaction carrying `plan` (what sendTx builds: heap frame + CU limit + CU price in front, one signature per signer + the fee payer); Infinity = far over the packet */
export function planWireSize(plan: EnginePlan, feePayer: PublicKey): number {
  const tx = new Transaction().add(
    ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1_000_000 }), ...plan.instructions,
  );
  tx.feePayer = feePayer; tx.recentBlockhash = PublicKey.default.toBase58();
  try {
    const msg = tx.serializeMessage();
    return 1 + 64 * msg[0] + msg.length;
  } catch { return Number.POSITIVE_INFINITY; } // web3.js cannot even encode a message over the packet limit
}

// ------------------------------------------------------------------ chain read + flow
export interface EnableChain extends TradingState {
  /** the market is winding down, resolved or closed, or its pool's date has come (pool-end.ts): nobody can trade on it again */
  closed?: boolean;
  /** the creator's notice on the vault, once given: when it ends, and whether the chain's clock has reached that */
  notice?: { end: bigint; ran: boolean };
  /** its funding never fades (token-costs.ts): no liquidity goes in from here */
  stays?: boolean;
  cfg: RiskCfg | null; cfgAddress: PublicKey | null;
  market: MarketMargins;
  /** the wallet's quote tokens (its associated token account), atoms */
  walletBalance: bigint;
}
/** the wallet's quote tokens. Only a missing token account is zero: a read that failed is an error, not an empty wallet */
export const readWalletQuote = (ctx: AddonsContext, wallet: PublicKey): Promise<bigint> =>
  ctx.conn.getTokenAccountBalance(getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, wallet), "confirmed").then((b) => BigInt(b.value.amount), (e) => {
    if (/could not find account|account \w+ not found/i.test(e instanceof Error ? e.message : String(e))) return 0n;
    throw e;
  });
export const LP_NOT_SHOWN = "The network has not shown this market's vault yet, so nothing was sent. Try again in a moment.";
export async function readEnableChain(ctx: AddonsContext, market: PublicKey, wallet: PublicKey): Promise<EnableChain> {
  const [mi, found, bal] = await Promise.all([
    ctx.conn.getAccountInfo(market, "confirmed"), discoverRiskCfg(ctx, market, wallet), // the opening wallet is the creator: its controller is at a known address
    readWalletQuote(ctx, wallet),
  ]);
  if (!mi) throw new Error("market account not found");
  const m = parseMarket(Buffer.from(mi.data)), margins = { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps, maxMoveBps: m.maxMoveBps };
  // the vault, its controller's account and the chain's clock in one answer: no request more, and a node that turns it down is asked again as before
  const [li, pool, clock] = found ? await ctx.conn.getMultipleAccountsInfo([found.cfg.lpPortfolio, found.address, SYSVAR_CLOCK_PUBKEY], "confirmed") : [], lp = li ? vaultNow(m, market, parsePortfolio(Buffer.from(li.data))) : null;
  // the controller and its funded LP account appear in one transaction: one without the other is a late answer, not an empty market
  if (found && !lp) throw new Error(LP_NOT_SHOWN);
  const over = pool ? await endedIn(ctx, pool.data, clock?.data) : false, end = pool ? lockOf(pool.data)?.end ?? null : null, now = clockSecs(clock?.data);
  return { ...tradingStateOf({ cfg: found?.cfg ?? null, lpEquity: lp ? lp.capital + lp.totalLockedMm : 0n }), closed: m.status !== STATUS.ACTIVE || over, ...(end !== null && now !== null ? { notice: { end, ran: now >= end } } : {}), ...(fundingStays(m) ? { stays: true } : {}), cfg: found?.cfg ?? null, cfgAddress: found?.address ?? null, market: margins, walletBalance: bal };
}

/** `record`: the market's Launcher MarketRecord (MarketItem.record); InitRisk of a launched market is refused without it (notAuthority 1039) */
export interface EnableArgs extends EnableChoices { market: PublicKey; creator: PublicKey; lpAmount: bigint; record?: PublicKey | null;
  /** the user pressed "Add liquidity" on a market shown as emptied: only then may a plain deposit be sent */
  refill?: boolean;
  /** the form showed the words of a vault without the lock (planOpen) */
  saidUnlocked?: boolean;
}
export interface EnableResult { signatures: string[]; state: TradingState }
/** a refusal of a set-up step keeps its code and gets the plain wording (1023 here is InitRisk's badParams, not the trade's "does not reduce") */
export const plainSetupRefusal = (step: "init-risk" | "other") => (e: unknown): never => {
  const plain = e instanceof EngineRefusal ? plainRcSetupRefusal(e.code, step) : null;
  throw e instanceof EngineRefusal && plain ? new EngineRefusal(e.code, plain, e.flow, e) : e;
};
export const refusalError = (r: EnableRefusal[]) => new Error(r.map((x) => x.text).join(" "));

type Read = (ctx: AddonsContext, market: PublicKey, wallet: PublicKey) => Promise<EnableChain>;
/** reads of the chain after a send: 500 ms apart, about 30 s in all (the app's RPC proxy may serve an older answer for a few seconds) */
export const ENABLE_WAIT_TRIES = 60;
export const OPEN_NOT_SHOWN = "Sent, but the network has not shown it yet. The market opens by itself once it does.";
/** wait until the market reads open; a failed read is a late answer. Throws OPEN_NOT_SHOWN, and nothing more is sent */
export async function waitOpen(d: AddonFlowDeps, market: PublicKey, read: Read = readEnableChain): Promise<EnableChain> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < ENABLE_WAIT_TRIES; i++) {
    try { const s = await read(d.ctx, market, d.wallet.publicKey); if (s.stage === "ready") return s; } catch { /* late */ }
    await sleep(500);
  }
  throw new Error(OPEN_NOT_SHOWN);
}

/** the market ended while the wallet asked: nothing was sent (#4255) */
export const MARKET_ENDED_SIGNED = "This market ended while your wallet asked, so nothing was sent.";
/** the words by which a sentence says that the money went in (useMarketLimits reads them) */
const IN_VAULT = "Your USDC is in its vault.";
export const moneyWentIn = (message: string): boolean => message.includes(IN_VAULT);
/** who reads it: the press that opened the market, the one that added to its vault, or one that only found it over */
const OVER = { opening: "This market ended while you were opening it.", adding: "This market ended while you were adding to it.", found: "This market has ended." } as const;
/**
 * A market that is over with money in its vault, and the way to it (#4255). A vault of a launched market is locked, and pays after its creator's notice: `notice` is what the chain
 * says of one that was given; null: it was not read, so no time is named
 */
export const endedFilled = (how: keyof typeof OVER, notice?: EnableChain["notice"] | null): string => {
  const way = notice === null || notice?.ran ? " to see what you can take out" : `: a locked vault pays ${notice ? `from ${lockDate(notice.end)}` : "7 days after you give notice there"} and once nobody has a position`;
  return `${OVER[how]} ${IN_VAULT} Press Manage on it under My markets${way}.`;
};
export const ENDED_FILLED = endedFilled("opening");
/** whether the market has ended by now (closed: resolved, wound down, or its pool's date came). A read that fails or is late, 2 seconds at the most, says false: a slow node never stops an opening */
export async function endedNow(d: Pick<AddonFlowDeps, "ctx" | "wallet">, market: PublicKey, read: Read = readEnableChain): Promise<boolean> {
  const s = await orUndefined(new Promise<EnableChain>((ok) => ok(read(d.ctx, market, d.wallet.publicKey))), 2_000);
  return s?.closed === true;
}

/** a node's answer that says it did not take the transaction (all of 4xx but a time-out; a 429 is said in its own words) */
const NODE_SAID_NO = /^\s*4(?!08|29)\d\d\b/;
/** the same as lib/tx.ts reads it (its own test failed, no SOL for the fee): only where nothing says that the network was busy */
const nodeSaidNo = (e: unknown): boolean => { const m = e instanceof Error ? e.message : ""; return NODE_SAID_NO.test(m) || (!isRefusedAfterSigning(e) && !/^\s*4(08|29)\d*\b/.test(m) && !atomicSendMayHaveBroadcast(e)); };
/** longer than a signed transaction can live */
export const REFILL_HOLD_MS = 150_000;
export const REFILL_PENDING = "Your last deposit is not confirmed yet, so nothing more was sent. Wait a few minutes and look at the market again.";
export const REFILL_BUSY = "The network is busy and did not take your deposit. Wait 3 minutes, then press again.";
/**
 * When the deposits of a market that may still land were signed: also for another tab, and after a reload. One entry for each signature, and a send takes back only its own:
 * a window that is declined, or refused, says nothing about the deposit another window has signed.
 */
const refills = (() => {
  const mem = new Map<string, number[]>(), at = (k: string) => `percolator:refill:${k}`, box = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage; } catch { return null; } };
  // the browser's storage is what all tabs share: nothing there means nothing held, another tab may have taken it. This page's own copy counts only where storage could not be written
  const get = (k: string): number[] => mem.get(k) ?? box()?.getItem(at(k))?.split(",").map(Number).filter(Number.isFinite) ?? [];
  const put = (k: string, ts: number[]) => {
    const b = box();
    try { if (!b) throw 0; if (ts.length) b.setItem(at(k), ts.join(",")); else b.removeItem(at(k)); mem.delete(k); } catch { mem.set(k, ts); /* private window */ }
  };
  return {
    /** the newest signature that may still land */
    last: (k: string): number => Math.max(-Infinity, ...get(k)),
    add: (k: string, t: number) => put(k, [...get(k).filter((x) => t - x < REFILL_HOLD_MS), t]),
    remove: (k: string, t: number) => { const ts = get(k), i = ts.indexOf(t); if (i >= 0) put(k, ts.filter((_, n) => n !== i)); },
  };
})();
/** the holds of a confirmed send, by its signature: what `depositDone` takes back */
const sent = new Map<string, number[]>();
export const OPENED_BEFORE = "This market was opened before and has an empty vault now. Nothing was sent. You can add to your vault on your portfolio.";
export const MARKET_CLOSED = "This market has closed, so nothing was sent. You can launch a new one.";
/** the same where its vault holds money, from another tab or an earlier press */
export const MARKET_CLOSED_FILLED = "This market has closed, so nothing was sent. The USDC in your vault on it is under My markets.";
export const NO_PRICE_YET = "This market has no price yet, so nothing was sent. Press Finish launch on the Create page first.";
export const MARKET_NOT_SHOWN = "The network has not shown this market yet, so nothing was sent. Try again in a moment.";
/**
 * What goes in front of the money when a launched market is opened. A token's market takes its feed's price in the same transaction: refused when the feed has none that is fresh, and then no money
 * moves. null = its second step (price feed, first price, activation) has not landed
 */
async function priceBeside(ctx: AddonsContext, record: PublicKey): Promise<TransactionInstruction[] | null> {
  const info = await ctx.conn.getAccountInfo(record, "confirmed");
  if (!info) throw new Error(MARKET_NOT_SHOWN);
  let rec: ReturnType<typeof companions.launcher.parseMarketRecord>;
  try { rec = companions.launcher.parseMarketRecord(Buffer.from(info.data)); } catch { return []; } // not a record this app can read: the program decides
  // a token's market is never activated: it has its price as soon as its relay exists (both are made in one transaction)
  const prog = ctx.dep.feedRelay, relay = rec.oracleClass === companions.launcher.ORACLE_CLASS.feedRelay && prog ? await ctx.conn.getAccountInfo(rec.adapterCfg, "confirmed") : null;
  if (!prog || !relay?.owner.equals(prog)) return rec.verified !== 0 ? [] : null;
  return [priceNow({ feedRelay: prog, percolator: ctx.lean.deployment.programs.percolator, relayRoot: relayRootOf(ctx, prog) }, rec.adapterCfg, rec.market, companions.feedRelay.parseRelayCfg(Buffer.from(relay.data)).sourceAccount)];
}

/**
 * Sends a transaction with a plain deposit into the liquidity of `market`: one signature a press, and no other while the last one may still land. The hold is the caller's to end
 * (`depositDone`) once the chain shows the money.
 */
export async function sendDeposit(d: AddonFlowDeps, market: PublicKey, label: string, plan: () => Promise<EnginePlan>, read: Read = readEnableChain): Promise<string> {
  // a plain deposit can land again and again: until the chain shows the last one, or it can no longer land, this page sends no other
  const key = market.toBase58(), now = Date.now();
  if (now - refills.last(key) < REFILL_HOLD_MS) throw new Error(REFILL_PENDING);
  // the hold starts when the wallet has signed: whatever fails before that (declined, its window closed) sent nothing. A wallet that sends by itself may have sent when it fails
  const w = d.wallet, mine: number[] = [], hold = () => { const t = Date.now(); mine.push(t); refills.add(key, t); };
  const held = <T,>(f: ((tx: Transaction) => Promise<T>) | undefined, sends: boolean) => f && (async (tx: Transaction) => {
    try { const r = await f.call(w, tx); hold(); return r; } catch (e) { if (sends && !isNotBroadcast(e) && atomicSendMayHaveBroadcast(e)) hold(); throw e; }
  });
  // as a first opening (#4255): a wallet that signs before it sends is asked once more between its signature and the sending, and a market that ended meanwhile gets nothing sent
  const sign = held(w.signTransaction, false), looked = sign && (async (tx: Transaction) => { const signed = await sign(tx); if (await endedNow(d, market, read)) throw markNotBroadcast(new Error(MARKET_ENDED_SIGNED)); d.press?.check(); return signed; });
  const wallet = { ...w, publicKey: w.publicKey, signTransaction: looked, signAndSendTransaction: held(w.signAndSendTransaction, true) };
  const { signature } = await runPlan({ ...d, wallet }, label, plan, 1).catch((e) => { // one signature a press: a deposit that is signed twice can go in twice
    if (e instanceof EngineRefusal || isNotBroadcast(e) || nodeSaidNo(e)) for (const t of mine) refills.remove(key, t); // refused: nothing of this send went in
    // the hold stays (a deposit could land twice, a first opening cannot), so the text says how long
    else if (isRefusedAfterSigning(e)) throw new Error(REFILL_BUSY, { cause: e });
    return plainSetupRefusal("other")(e);
  });
  sent.set(signature, mine);
  return signature;
}
/** the chain shows this send's money: its hold ends, and only its own */
export const depositDone = (market: PublicKey, signature: string): void => {
  for (const t of sent.get(signature) ?? []) refills.remove(market.toBase58(), t);
  sent.delete(signature);
};
/** the last deposit was signed and its answer is not known: it may be in, or still land */
export const depositUnclear = (market: PublicKey): boolean => Date.now() - refills.last(market.toBase58()) < REFILL_HOLD_MS;

/**
 * Open a market that exists, or (`refill`) put liquidity back into one that was emptied: one wallet prompt, decided by what the chain shows now. An open market is left alone.
 * `before`: the price that goes in with the money (priceBeside), from a caller that has just seen the price step confirmed: a node that is behind may not show it yet.
 */
export async function openTradingFlow(d: AddonFlowDeps, a: EnableArgs, deps: { read?: Read; before?: TransactionInstruction[] } = {}): Promise<EnableResult> {
  if (!d.wallet.publicKey.equals(a.creator)) throw new Error("Only the market's creator can open it: this wallet did not create the market.");
  const read = deps.read ?? readEnableChain, st = await readAgain(d, () => read(d.ctx, a.market, a.creator));
  if (st.closed) throw new Error(st.lpEquity > 0n ? MARKET_CLOSED_FILLED : MARKET_CLOSED);
  if (st.stays && st.stage !== "ready") throw new Error(FUNDING_STAYS); // neither opened nor filled up again
  if (st.stage === "ready") return { signatures: [], state: st };
  if (st.cfg && !st.cfg.lpAuth.equals(a.creator)) throw new Error(`This market's vault belongs to another wallet (${st.cfg.lpAuth.toBase58().slice(0, 6)}…), so this app will not add any.`);
  if (st.cfg && !a.refill) throw new Error(OPENED_BEFORE);
  const before = deps.before ?? (!st.cfg && a.record ? await readAgain(d, () => priceBeside(d.ctx, a.record!)) : []);
  if (!before) throw new Error(NO_PRICE_YET);
  const dials = defaultDials(st.market, a.creator, a), bad = validateEnable({ market: st.market, dials, lpAmount: a.lpAmount, walletBalance: st.walletBalance });
  const relevant = st.stage === "no-risk" ? bad : bad.filter((r) => r.name === "walletBalanceLow" || r.name === "lpAmountZero" || r.name === "lpAmountLow");
  if (relevant.length) throw refusalError(relevant);
  const plan = () => readAgain(d, () => st.cfg ? planProvide(d.ctx, { creator: a.creator, lpPortfolio: st.cfg!.lpPortfolio, lpAmount: a.lpAmount }) : planOpen(d.ctx, { creator: a.creator, market: a.market, dials, lpAmount: a.lpAmount, record: a.record, before, saidUnlocked: a.saidUnlocked }));
  if (!st.cfg) {
    // a wallet that signs before it sends is asked once more between its signature and the sending: a market that ended meanwhile gets nothing sent (#4255)
    const w = d.wallet, signsFirst = w.signTransaction ? { signTransaction: async (tx: Transaction) => { const signed = await w.signTransaction!.call(w, tx); if (await endedNow(d, a.market, read)) throw markNotBroadcast(new Error(MARKET_ENDED_SIGNED)); d.press?.check(); /* the look took time: the page may have been left in it */ return signed; } } : {};
    const { signature } = await runPlan({ ...d, wallet: { ...w, publicKey: w.publicKey, ...signsFirst } as typeof w }, "Opening the market…", plan).catch(plainSetupRefusal("init-risk"));
    const state = await waitOpen(d, a.market, read);
    if (state.closed) throw new Error(endedFilled("opening", state.notice));
    return { signatures: [signature], state };
  }
  const signature = await sendDeposit(d, a.market, "Adding to your vault…", plan, read);
  const state = await waitOpen(d, a.market, read);
  depositDone(a.market, signature);
  if (state.closed) throw new Error(endedFilled("adding", state.notice));
  return { signatures: [signature], state };
}
