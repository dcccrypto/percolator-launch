/**
 * "Enable trading" for a launcher-created market (the creator's setup of the RiskController, ~/leanmig/e2e/journey/journey.ts S3 step by step):
 *   1/2 InitRisk: create the RC cfg (552 B) + the LP portfolio (Core, owner = the RC PDA) + InitRisk with the dials
 *   2/2 InitReceiver x2 + LP provision in ONE transaction (ux-speed-1223): create two receiver portfolios + op 12 for each side (rxLong, rxShort), then Core deposits into
 *       the LP (the creator's amount) and into each receiver (RX_DEPOSIT: the receivers' gate needs IM(leg + 4 atoms) + fee). The two used to be separate prompts
 *       (840 B and 542 B); together 929 B as one transaction (measured; 1358 B as two), inside the 1232 B packet (a test holds that). InitRisk stays alone: with the receivers it would be over the limit.
 * A market that an older version of this app left half-way (receivers set up, no liquidity) still gets its own liquidity-only step.
 * Each step is its own transaction (one wallet prompt) and the flow is DRIVEN BY CHAIN STATE, not by a session: pressing the button again after a refusal,
 * a closed tab or a lost confirmation reads what already landed and continues from the first step still missing.
 * Dials: the journey's, scaled to the market (InitRisk's `dialsOk`, Companions/RiskController.lean ~1186: leverage tiers <= lTier = 1e6 / imBps, spread + util
 * below im - mm, the lambda tie, launch leverage >= 1x). The creator chooses the LP amount, the spread and the top leverage; the three authorities (risk, LP
 * withdrawal, report key) default to the creator's wallet. The program stays the authority; `validateEnable` mirrors it only to name a refusal before a prompt.
 */
import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PORTFOLIO_SIZE, parseMarket, parsePortfolio, companions } from "@percolator/lean";
import type { AddonsContext, AddonFlowDeps } from "../context";
import { runPlan, EngineRefusal } from "../context";
import { plainRcSetupRefusal } from "./rc";
import type { EnginePlan } from "../../types";
import { discoverRiskCfg, parseOwnedRiskCfg, RC_CFG_SIZE } from "./rc";
import { rentFor } from "../../rent";
import { formatUnits } from "../../units";

const { riskController: RC } = companions;
type RiskCfg = companions.riskController.RiskCfg;
export type Dials = companions.riskController.Dials;

/** 5 USDC in each receiver (journey S3: RX_DEP) */
export const RX_DEPOSIT = 5_000_000n;
/** the packet limit a wallet-signed transaction must fit (sendTx adds heap frame + CU limit + CU price in front) */
export const MAX_TX_BYTES = 1232;
/** the creator's LP deposit offered by default, in quote atoms (1,000 USDC) */
export const DEFAULT_LP_DEPOSIT = 1_000_000_000n;

/**
 * Adding liquidity (step 3 puts the creator's money into the RC LP portfolio and 5 USDC into each receiver) is paused while this app has no way to take it out
 * again: the app builds no RC LpWithdraw yet (ui-lp-withdraw-1222). The whole button is paused, not only step 3, so a market is not left half set up.
 * The PR that ships the withdraw flow sets this to false.
 */
export const LP_DEPOSIT_PAUSED = false;
export const LP_DEPOSIT_PAUSED_LINE = "Enabling trading is paused because it adds liquidity and this app cannot take liquidity back out yet; liquidity already added stays on chain under the market's LP authority (the creator's wallet unless set otherwise), which controls it, and this app cannot withdraw it for them yet.";

export interface MarketMargins { imBps: bigint; mmBps: bigint; tradeFeeBps: bigint; /** the market's minimum margin per leg (what a settlement account keeps back is computed from it) */ minMm?: bigint; markPrice?: bigint }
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
  const spread = c.spreadBps ?? min(budget, max(min(20n, budget / 11n), 2n * m.tradeFeeBps));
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
export function validateEnable(a: { market: MarketMargins; dials: Dials; lpAmount: bigint; walletBalance: bigint; rxCount?: number }): EnableRefusal[] {
  const out: EnableRefusal[] = [], d = a.dials, m = a.market, r = (name: string, text: string) => out.push({ name, text });
  if (!(m.imBps > 0n && m.imBps <= 10_000n)) { r("marketMarginRange", "This market's initial margin is outside 0-100%, so a risk controller cannot be set up for it."); return out; }
  const lTier = lTierOf(m.imBps);
  if (!RC.tieOk(d.lambdaBps, m.imBps, m.tradeFeeBps)) r("lambdaTie", "The liquidity scale is too large for this market's margin and fee (it must stay within the market's margin plus fee).");
  if (d.lambdaBps < 1n) r("lambdaRange", "The liquidity scale must be at least 1.");
  if (d.kinkBps >= 10_000n) r("kinkRange", "The utilisation kink must be below 100%.");
  if (d.utilMaxBps > 2000n) r("utilRange", "The most the utilisation fee can add is 20%.");
  if (m.imBps <= m.mmBps) r("marginOrder", "This market's initial margin must be above its maintenance margin.");
  else if (d.spreadBps + d.utilMaxBps >= m.imBps - m.mmBps) r("spreadTooWide", `The spread plus the utilisation fee (${Number(d.spreadBps + d.utilMaxBps) / 100}%) must stay below the gap between this market's initial and maintenance margin (${Number(m.imBps - m.mmBps) / 100}%).`);
  if (m.imBps > m.mmBps && 2n * m.tradeFeeBps > m.imBps - m.mmBps - 1n) r("feeTooHighForMargin", `This market's trading fee (${Number(m.tradeFeeBps) / 100}%) is too high for the gap between its initial and maintenance margin (${Number(m.imBps - m.mmBps) / 100}%): the spread must be at least twice the fee and stay below that gap, so trading cannot be enabled on this market. A new market needs a fee of at most ${Number(maxTradeFeeFor(m.imBps, m.mmBps)) / 100}%.`);
  else if (2n * m.tradeFeeBps > d.spreadBps) r("spreadBelowFee", `The spread must be at least twice the market's trading fee: at least ${Number(2n * m.tradeFeeBps) / 100}% (the fee is ${Number(m.tradeFeeBps) / 100}%).`);
  if (d.lLaunch < 100n || d.lLaunch > lTier || d.lLaunch > d.lev[0]) r("launchLeverageRange", `The starting leverage must be at least 1x and no more than the first leverage tier and the market's own limit (${Number(lTier) / 100}x).`);
  if (!(d.thr[0] >= 1n && d.thr[0] < d.thr[1] && d.thr[1] < d.thr[2])) r("thresholdsOrder", "The size thresholds must rise: small below medium below large.");
  if (!(d.lev[0] <= d.lev[1] && d.lev[1] <= d.lev[2])) r("leverageTiersOrder", "The leverage tiers must not fall as the market grows.");
  if (d.lev[2] > lTier) r("leverageAboveMarketLimit", `The top leverage (${Number(d.lev[2]) / 100}x) is above what this market's margin allows (${Number(lTier) / 100}x).`);
  if (!(d.epochSlots >= 1n && d.epochSlots <= 216_000n) || d.venueMode > 1 || d.attMaxTier > 3) r("epochRange", "The leverage epoch must be between 1 and 216,000 slots.");
  if (d.padBps !== undefined && d.padBps !== 0n && (d.padBps < RC.PAD_MIN || d.padBps > RC.PAD_MAX)) r("padRange", `The stress pad must be between ${RC.PAD_MIN} and ${RC.PAD_MAX} bps.`);
  if (d.lpAuth.equals(PublicKey.default)) r("lpAuthZero", "The LP authority must be a real wallet: with none, the liquidity could never be withdrawn.");
  if (a.lpAmount <= 0n) r("lpAmountZero", "Choose how much liquidity to provide: it must be above zero.");
  else if (a.lpAmount < EMPTY_BELOW) r("lpAmountZero", `Choose how much liquidity to provide: at least ${usdc(EMPTY_BELOW)}.`);
  else {
    const need = a.lpAmount + RX_DEPOSIT * BigInt(a.rxCount ?? 2);
    if (a.walletBalance < need) r("walletBalanceLow", `Providing ${usdc(a.lpAmount)} plus ${usdc(RX_DEPOSIT)} for each of the two settlement accounts takes ${usdc(need)}; this wallet holds ${usdc(a.walletBalance)}.`);
  }
  return out;
}

// ------------------------------------------------------------------ state
export type TradingStage = "no-risk" | "no-receivers" | "no-liquidity" | "ready";
export interface TradingState {
  stage: TradingStage;
  /** LP portfolio equity (capital + locked margin), quote atoms */
  lpEquity: bigint;
  /** capital in each receiver, quote atoms */
  rx: { long: bigint; short: bigint };
  /** who may withdraw the LP's money (the cfg's lpAuth); null before InitRisk */
  lpAuth: PublicKey | null;
}
/** an LP or settlement account holding less than this (1 USDC) counts as empty: anyone can send it a few atoms, and that must neither open a market nor replace what its creator puts in */
export const EMPTY_BELOW = 1_000_000n;
export function tradingStateOf(a: { cfg: (Pick<RiskCfg, "rxLong" | "rxShort" | "lpAuth"> & Partial<Pick<RiskCfg, "rcLong" | "rcShort">>) | null; lpEquity: bigint; rx: { long: bigint; short: bigint } | null }): TradingState {
  const rx = a.rx ?? { long: 0n, short: 0n };
  if (!a.cfg) return { stage: "no-risk", lpEquity: 0n, rx, lpAuth: null };
  const set = !a.cfg.rxLong.equals(PublicKey.default) && !a.cfg.rxShort.equals(PublicKey.default);
  // a market people hold positions on through the controller has been open: it stays open (they must be able to close) as long as anything is left in the three accounts
  const least = (a.cfg.rcLong ?? 0n) + (a.cfg.rcShort ?? 0n) > 0n ? 1n : EMPTY_BELOW;
  const stage: TradingStage = !set ? "no-receivers" : a.lpEquity >= least && rx.long >= least && rx.short >= least ? "ready" : "no-liquidity";
  return { stage, lpEquity: a.lpEquity, rx, lpAuth: a.cfg.lpAuth };
}
/** why Buy / Sell are off (null = on). `undefined` = a market that has no setup of ours to wait for (base deployment markets). */
export function tradeBlockReason(t: TradingState | null | undefined, paused: boolean = LP_DEPOSIT_PAUSED): string | null {
  if (!t) return null;
  if (t.stage === "ready") return null;
  return paused ? "This market is not open yet, and opening new markets is paused for now." : "This market is not open for trading yet.";
}
export const stageLine = (t: TradingState): string => {
  switch (t.stage) {
    case "no-risk": return "Not open yet";
    case "no-receivers": return "Not open yet: liquidity still to add";
    case "no-liquidity": return "Not open yet: liquidity still to add";
    case "ready": return `Open. Liquidity ${usdc(t.lpEquity)}`;
  }
};

// ------------------------------------------------------------------ plans (fresh accounts are created by the plan; the creator pays)
const create = (from: PublicKey, k: PublicKey, space: number, lamports: number, owner: PublicKey) => SystemProgram.createAccount({ fromPubkey: from, newAccountPubkey: k, lamports, space, programId: owner });
const rcProgram = (ctx: AddonsContext) => { const p = ctx.dep.risk?.program; if (!p) throw new Error("no RiskController program in this deployment"); return p; };

/**
 * "Only once", enforced by the network: the transaction that carries these two instructions allocates an account whose address follows from the creator, the market and
 * the step. A second transaction for the same step (another tab or device, a press after a late read, an earlier one that lands late) fails as a whole, whatever it carries.
 * Transfer + allocate, not createAccount: lamports sent to the address by a stranger must not block it. Costs about 0.0009 SOL.
 */
export type Once = "risk" | "liquidity";
/** `n`: the liquidity can be added again after it was all taken out; the first time is 0, each later one has its own number */
const onceSeed = (market: PublicKey, step: Once, n: number) => `${step === "risk" ? "r" : "l"}${market.toBase58().slice(0, 24)}${n || ""}`;
/** how many of the liquidity claims a read looks at; later additions carry none */
export const LIQUIDITY_CLAIMS = 5;
export const onceAddress = (creator: PublicKey, market: PublicKey, step: Once, n = 0): Promise<PublicKey> => PublicKey.createWithSeed(creator, onceSeed(market, step, n), SystemProgram.programId);
export async function claimOnce(ctx: AddonsContext, creator: PublicKey, market: PublicKey, step: Once, n = 0): Promise<TransactionInstruction[]> {
  const at = await onceAddress(creator, market, step, n);
  return [
    SystemProgram.transfer({ fromPubkey: creator, toPubkey: at, lamports: await rentFor(ctx.conn, 1) }),
    SystemProgram.allocate({ accountPubkey: at, basePubkey: creator, seed: onceSeed(market, step, n), space: 1, programId: SystemProgram.programId }),
  ];
}
export const ALREADY_OPENING = "This market is already being opened, maybe in another tab. Wait a few seconds and look again.";
/** the refusal of a second claim (the System program's "already in use") */
export function isClaimed(e: unknown): boolean {
  const o = e as { message?: unknown; logs?: unknown; cause?: unknown; transactionMessage?: unknown } | null;
  return !!o && (/already in use/i.test([o.message, o.transactionMessage, ...(Array.isArray(o.logs) ? o.logs : [])].join(" ")) || (!!o.cause && isClaimed(o.cause)));
}

/** step 1: [create cfg, create LP portfolio, InitRisk], signers: the two fresh keys. The creator signs as payer (RC v8c: `payer` must control the market's rewardRecipient: with a launched market, via `record` as the 8th account) */
export async function planInitRisk(ctx: AddonsContext, a: { creator: PublicKey; market: PublicKey; dials: Dials; record?: PublicKey | null; claim?: TransactionInstruction[] }): Promise<EnginePlan> {
  const prog = rcProgram(ctx), p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  const [cfg, lp] = [Keypair.generate(), Keypair.generate()];
  const [rcPda, bump] = RC.deriveRcPda(prog, cfg.publicKey);
  const [cfgRent, lpRent] = await Promise.all([rentFor(ctx.conn, RC_CFG_SIZE), rentFor(ctx.conn, PORTFOLIO_SIZE)]);
  return {
    label: "set up the risk controller", signers: [cfg, lp], created: cfg.publicKey,
    instructions: [
      create(a.creator, cfg.publicKey, RC_CFG_SIZE, cfgRent, prog), create(a.creator, lp.publicKey, PORTFOLIO_SIZE, lpRent, p),
      RC.initRisk(prog, { cfg: cfg.publicKey, payer: a.creator, percolator: p, dex, market: a.market, lpPortfolio: lp.publicKey, rcPda, bump, dials: a.dials, ...(a.record ? { launcherRecord: a.record } : {}) }),
      ...(a.claim ?? []),
    ],
  };
}

/** receivers that exist already: InitReceiver is open to anyone, so a stranger can have made one of the two; the program refuses to set a side twice */
export type HaveRx = { long: PublicKey | null; short: PublicKey | null };
/** step 2: [create rxLong, create rxShort, InitReceiver long, InitReceiver short], signers: the two fresh keys (anyone may send; the creator pays) */
export async function planInitReceivers(ctx: AddonsContext, a: { creator: PublicKey; cfg: PublicKey; have?: HaveRx }): Promise<EnginePlan & { rx: { long: PublicKey; short: PublicKey } }> {
  const prog = rcProgram(ctx), p = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  const [xl, xs] = [Keypair.generate(), Keypair.generate()];
  const [rcPda] = RC.deriveRcPda(prog, a.cfg);
  const rent = await rentFor(ctx.conn, PORTFOLIO_SIZE);
  const make = [...(a.have?.long ? [] : [{ key: xl, long: true }]), ...(a.have?.short ? [] : [{ key: xs, long: false }])];
  return {
    label: "set up receivers", signers: make.map((m) => m.key), rx: { long: a.have?.long ?? xl.publicKey, short: a.have?.short ?? xs.publicKey },
    instructions: [
      ...make.map((m) => create(a.creator, m.key.publicKey, PORTFOLIO_SIZE, rent, p)),
      ...make.map((m) => RC.initRx(prog, { cfg: a.cfg, percolator: p, dex, rx: m.key.publicKey, rcPda, long: m.long })),
    ],
  };
}

/** step 3: Core deposits from the creator's token account into the LP and (when still empty) into each receiver. Only what is missing. */
export async function planProvide(ctx: AddonsContext, a: { creator: PublicKey; rc: { lpPortfolio: PublicKey; rxLong: PublicKey; rxShort: PublicKey }; lpAmount: bigint; need: { lp: boolean; rxLong: boolean; rxShort: boolean }; claim?: TransactionInstruction[] }): Promise<EnginePlan> {
  const src = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, a.creator);
  const dep = (portfolio: PublicKey, amount: bigint) => ctx.lean.client.deposit({ portfolio, depositor: a.creator, sourceToken: src, amount });
  const ixs: TransactionInstruction[] = [];
  if (a.need.lp) ixs.push(...(await dep(a.rc.lpPortfolio, a.lpAmount)));
  if (a.need.rxLong) ixs.push(...(await dep(a.rc.rxLong, RX_DEPOSIT)));
  if (a.need.rxShort) ixs.push(...(await dep(a.rc.rxShort, RX_DEPOSIT)));
  return { label: "add liquidity", signers: [], instructions: [...ixs, ...(a.claim ?? [])] };
}

/** the wire size of a signed transaction carrying `plan` (Infinity when it cannot be encoded: far over the packet) (what sendTx builds: heap frame + CU limit + CU price in front, one signature per signer + the fee payer) */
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

/** the label of the one-transaction step: the flow recognises a send that carried the liquidity by it */
export const MERGED_LABEL = "set up receivers and add liquidity";

/**
 * step 2 of 2: the receivers AND the liquidity in one transaction. The deposits name the receivers' fresh keys (known before anything lands) and the cfg's LP portfolio,
 * and run after the two InitReceiver instructions in the same transaction. If the two do not fit one packet (never with the current accounts, a test holds that)
 * only the receivers go, and the liquidity follows in a second step of the same press, as before.
 */
export async function planReceiversAndProvide(ctx: AddonsContext, a: { creator: PublicKey; cfg: PublicKey; lpPortfolio: PublicKey; lpAmount: bigint; needLp: boolean; have?: HaveRx; claim?: TransactionInstruction[] }): Promise<EnginePlan> {
  const rx = await planInitReceivers(ctx, { creator: a.creator, cfg: a.cfg, have: a.have });
  const prov = await planProvide(ctx, { creator: a.creator, rc: { lpPortfolio: a.lpPortfolio, rxLong: rx.rx.long, rxShort: rx.rx.short }, lpAmount: a.lpAmount, need: { lp: a.needLp, rxLong: true, rxShort: true }, claim: a.claim });
  const merged: EnginePlan = { label: MERGED_LABEL, signers: rx.signers, instructions: [...rx.instructions, ...prov.instructions] };
  return planWireSize(merged, a.creator) <= MAX_TX_BYTES ? merged : rx;
}

// ------------------------------------------------------------------ chain read + flow
export interface EnableChain extends TradingState {
  cfg: RiskCfg | null; cfgAddress: PublicKey | null;
  rc: { lpPortfolio: PublicKey; rxLong: PublicKey; rxShort: PublicKey } | null;
  market: MarketMargins;
  /** the wallet's quote tokens (its associated token account), atoms */
  walletBalance: bigint;
  /** the liquidity step was done once on this market (its claim was made); absent = not known, treated as not done */
  provided?: boolean;
  /** the first liquidity claim that is still free; null = all used */
  nextClaim?: number | null;
}
const isSet = (x: PublicKey) => !x.equals(PublicKey.default);
export async function readEnableChain(ctx: AddonsContext, market: PublicKey, wallet: PublicKey): Promise<EnableChain> {
  const ata = getAssociatedTokenAddressSync(ctx.lean.deployment.quoteMint, wallet);
  const [mi, found, bal] = await Promise.all([
    ctx.conn.getAccountInfo(market, "confirmed"), discoverRiskCfg(ctx, market),
    ctx.conn.getTokenAccountBalance(ata, "confirmed").then((b) => BigInt(b.value.amount)).catch(() => 0n),
  ]);
  if (!mi) throw new Error("market account not found");
  const m = parseMarket(Buffer.from(mi.data)), margins = { imBps: m.imBps, mmBps: m.mmBps, tradeFeeBps: m.tradeFeeBps };
  if (!found) return { ...tradingStateOf({ cfg: null, lpEquity: 0n, rx: null }), cfg: null, cfgAddress: null, rc: null, market: margins, walletBalance: bal };
  // The config, its accounts and the liquidity claim come from ONE answer: read apart, a late node could show the receivers without the money that landed with them, and the
  // liquidity would be paid again. The scan above only finds the address; when it was older than the answer, ask again for the accounts the answer names.
  const claims = await Promise.all(Array.from({ length: LIQUIDITY_CLAIMS }, (_, n) => onceAddress(wallet, market, "liquidity", n)));
  let c = found.cfg, infos: ({ data: Uint8Array } | null)[] = [], nextClaim: number | null = null;
  for (let i = 0; ; i++) {
    const asked = [c.lpPortfolio, c.rxLong, c.rxShort];
    const [cfgInfo, ...others] = await ctx.conn.getMultipleAccountsInfo([found.address, ...claims, ...asked.filter(isSet)], "confirmed"), rest = others.slice(claims.length);
    if (!cfgInfo) throw new Error("The network is a little behind. Try again in a moment.");
    c = parseOwnedRiskCfg(ctx, cfgInfo);
    // a claim that was made is the allocated byte. Lamports anyone sends to the address make an account of 0 bytes: that is not a claim
    const free = claims.findIndex((_, x) => others[x]?.data.length !== 1);
    nextClaim = free < 0 ? null : free;
    let n = 0; infos = asked.map((x) => (isSet(x) ? rest[n++] ?? null : null));
    if ([c.lpPortfolio, c.rxLong, c.rxShort].every((x, j) => x.equals(asked[j]))) break;
    if (i >= 3) throw new Error("The network is a little behind. Try again in a moment.");
  }
  const cap = (i: { data: Uint8Array } | null | undefined) => (i ? parsePortfolio(Buffer.from(i.data)) : null);
  const lp = cap(infos[0]), rl = cap(infos[1]), rs = cap(infos[2]);
  const st = tradingStateOf({ cfg: c, lpEquity: lp ? lp.capital + lp.totalLockedMm : 0n, rx: { long: rl?.capital ?? 0n, short: rs?.capital ?? 0n } });
  return { ...st, cfg: c, cfgAddress: found.address, rc: { lpPortfolio: c.lpPortfolio, rxLong: c.rxLong, rxShort: c.rxShort }, market: margins, walletBalance: bal, provided: nextClaim !== 0, nextClaim };
}

/** `record`: the market's Launcher MarketRecord (MarketItem.record); RC v8c refuses InitRisk of a launched market without it (notAuthority 1039) */
export interface EnableArgs extends EnableChoices { market: PublicKey; creator: PublicKey; lpAmount: bigint; record?: PublicKey | null }
export interface EnableResult { signatures: string[]; state: TradingState }
/** a refusal of a set-up step keeps its code and gets the plain wording (1023 here is InitRisk's badParams, not the trade's "does not reduce") */
export const plainSetupRefusal = (step: "init-risk" | "other") => (e: unknown): never => {
  if (isClaimed(e)) throw new Error(ALREADY_OPENING);
  const plain = e instanceof EngineRefusal ? plainRcSetupRefusal(e.code, step) : null;
  throw e instanceof EngineRefusal && plain ? new EngineRefusal(e.code, plain, e.flow, e) : e;
};
const refusalError = (r: EnableRefusal[]) => new Error(r.map((x) => x.text).join(" "));

/**
 * Run the missing steps (up to 2 wallet prompts, one each; 3 for a market an older version left half-way). Chain-driven: re-reading after each step, so the flow resumes wherever it stopped.
 * `deps.read` is injectable for tests.
 */
/** reads of the chain after a step: 500 ms apart, about 30 s in all */
export const ENABLE_WAIT_TRIES = 60;
export async function enableTradingFlow(
  d: AddonFlowDeps, a: EnableArgs, deps: { read?: (ctx: AddonsContext, market: PublicKey, wallet: PublicKey) => Promise<EnableChain>; paused?: boolean } = {},
): Promise<EnableResult> {
  if (!d.wallet.publicKey.equals(a.creator)) throw new Error("Only the market's creator can enable trading on it: this wallet did not create the market.");
  if (deps.paused ?? LP_DEPOSIT_PAUSED) throw new Error(LP_DEPOSIT_PAUSED_LINE);
  const read = deps.read ?? readEnableChain, sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const signatures: string[] = [];
  let st = await read(d.ctx, a.market, a.creator);
  for (let step = 0; step < 4 && st.stage !== "ready"; step++) {
    if (st.cfg && !st.cfg.lpAuth.equals(a.creator)) {
      throw new Error(`A risk controller already exists on this market with a different LP authority (${st.cfg.lpAuth.toBase58().slice(0, 6)}…). Liquidity put in would be controlled by that key, so this app will not add any.`);
    }
    const choices = { spreadBps: a.spreadBps, maxLevX100: a.maxLevX100 };
    const dials = defaultDials(st.market, a.creator, choices);
    const need = {
      // until the creator's own liquidity went in once, whatever others put there does not count for it
      lp: st.lpEquity < EMPTY_BELOW || (st.provided === false && st.lpEquity < a.lpAmount),
      rxLong: st.rx.long < EMPTY_BELOW, rxShort: st.rx.short < EMPTY_BELOW,
    };
    const refusals = validateEnable({ market: st.market, dials: st.stage === "no-risk" ? dials : { ...dials, lpAuth: st.cfg?.lpAuth ?? a.creator }, lpAmount: need.lp ? a.lpAmount : EMPTY_BELOW, walletBalance: need.lp ? st.walletBalance : st.walletBalance + EMPTY_BELOW, rxCount: st.stage === "no-liquidity" ? Number(need.rxLong) + Number(need.rxShort) : 2 });
    if (st.stage !== "no-receivers" && refusals.length) throw refusalError(refusals);
    const before = st.stage, claimNo = st.nextClaim !== undefined ? st.nextClaim : st.provided ? null : 0;
    // claims that were made while the LP account is empty in the same answer: the liquidity was added and withdrawn since, and the creator is adding it again
    const liquidityClaim = async () => (claimNo === null ? [] : claimOnce(d.ctx, a.creator, a.market, "liquidity", claimNo));
    let plan: () => Promise<EnginePlan>;
    if (st.stage === "no-risk") plan = async () => planInitRisk(d.ctx, { creator: a.creator, market: a.market, dials, record: a.record, claim: await claimOnce(d.ctx, a.creator, a.market, "risk") });
    else if (st.stage === "no-receivers") {
      // one transaction for the receivers and the liquidity: the wallet and balance must be able to pay the deposits now, so those refusals apply at this stage too
      const bal = refusals.filter((r) => r.name === "walletBalanceLow" || r.name === "lpAmountZero");
      if (bal.length) throw refusalError(bal);
      // only when exactly ONE side exists: with both there, this read is old, and the InitReceivers in the transaction are what refuses it
      const one = !!st.rc && isSet(st.rc.rxLong) !== isSet(st.rc.rxShort);
      const have: HaveRx = { long: one && isSet(st.rc!.rxLong) ? st.rc!.rxLong : null, short: one && isSet(st.rc!.rxShort) ? st.rc!.rxShort : null };
      plan = async () => planReceiversAndProvide(d.ctx, { creator: a.creator, cfg: st.cfgAddress!, lpPortfolio: st.rc!.lpPortfolio, lpAmount: a.lpAmount, needLp: need.lp, have, claim: await liquidityClaim() });
    }
    else plan = async () => planProvide(d.ctx, { creator: a.creator, rc: st.rc!, lpAmount: a.lpAmount, need, claim: await liquidityClaim() });
    const n = signatures.length + 1;
    const { signature, plan: sent } = await runPlan(d, `${n}: ${before === "no-risk" ? "setting up the risk controller" : before === "no-receivers" ? "setting up the settlement accounts and adding liquidity" : "adding liquidity"}…`, plan).catch(plainSetupRefusal(before === "no-risk" ? "init-risk" : "other"));
    signatures.push(signature);
    // the next step reads what this one wrote: wait (bounded) until the node serves it. 30 s: the app's /api/rpc proxy may serve a program scan (the risk cfg) from a 15 s cache
    // and a rate-limited RPC answers late; 10 s was not enough (seen on devnet: the step landed, the flow gave up, the page showed the new stage a few seconds later).
    // A transaction that carried the liquidity deposit (the merged step) is only seen as done when the market reads READY: the cfg and the portfolios may be served out of step by
    // different nodes, and a read showing the receivers but not yet the deposit (stage no-liquidity) must not make this press deposit the liquidity a second time (council r1 F1).
    // If it never reads ready, nothing more is sent in this press: a later press starts from a fresh read.
    // The same holds for the liquidity-only step (before = no-liquidity): its only next stage is ready, so an empty scan or an old portfolio read in between must not count as done (council r2 G3).
    const carriedLiquidity = sent.label === MERGED_LABEL || before === "no-liquidity";
    const settled = (x: EnableChain) => (carriedLiquidity ? x.stage === "ready" : x.stage !== before);
    let tries = 0;
    // The step is ALREADY sent here: a read that fails (a rate-limited public RPC answers 429) is a late answer, not an error to show. It is tried again; only if no read ever shows the step
    // does the press end with the message below (measured on the hosted devnet: both sends landed and the market was live, yet the page showed "network is busy").
    do { try { st = await read(d.ctx, a.market, a.creator); if (settled(st)) break; } catch { /* try again */ } await sleep(500); } while (++tries < ENABLE_WAIT_TRIES);
    if (!settled(st)) throw new Error("The step was sent but the network has not shown it yet. Press Enable trading again in a moment: it continues where it stopped.");
  }
  return { signatures, state: st };
}
