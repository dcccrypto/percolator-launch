/**
 * Launch a market AND open it for trading in one press: 2 wallet approvals with a wallet that can sign several transactions at once.
 *   approval 1: create the market (record + market + LaunchMarket)
 *   approval 2: price feed + activate, risk controller, settlement accounts + liquidity (3 transactions, signed together, sent one after another)
 * A transaction goes out only after the one before it is confirmed, and nothing is sent after a failure. Moving to another page of the app does not stop a batch; closing the tab does.
 * The liquidity is in the last one, together with the accounts it needs, so money never moves unless every step before it landed.
 * The risk step and the liquidity step each carry a claim (claimOnce): the network lets each land once per market, whatever other tabs, devices or late reads do.
 * What is missing after an interruption is read from the chain (enableTradingFlow), never from what this file remembers.
 */
import { PublicKey, type Transaction } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { broadcastSignedTx, buildBatchTx, getFreshBlockhash, getPriorityFee, isBlockhashExpiredError, presimulateOrThrow, signAllCompat, LIGHTHOUSE_PROGRAM_ID } from "@/lib/tx";
import { ENGINE_TX_COMPUTE_UNITS } from "../../send";
import { invalidateReads } from "../../poll";
import type { EnginePlan } from "../../types";
import { runPlan, type AddonFlowDeps } from "../context";
import {
  claimOnce, defaultDials, enableTradingFlow, isClaimed, plainSetupRefusal, LP_DEPOSIT_PAUSED, LP_DEPOSIT_PAUSED_LINE, planInitRisk, planReceiversAndProvide, readEnableChain, validateEnable, ENABLE_WAIT_TRIES, MERGED_LABEL, RX_DEPOSIT,
  type EnableArgs, type EnableChain, type EnableChoices, type EnableRefusal, type EnableResult, type MarketMargins,
} from "../views/enable";
import { launchMarketFlow, type LaunchResult } from "./flows";
import type { LaunchInputs, LaunchSession } from "./plans";
import type { LaunchStore } from "./store";

export type BatchWallet = AddonFlowDeps["wallet"] & { signAllTransactions?: (txs: Transaction[]) => Promise<Transaction[]> };
export type OpenDeps = Omit<AddonFlowDeps, "wallet"> & { wallet: BatchWallet };
/** what the creator chooses for opening the market */
export interface OpenChoices extends EnableChoices { lpAmount: bigint }

export const canSignTogether = (w: BatchWallet): boolean => !!w.signAllTransactions;
export const OPEN_NOT_SHOWN = "Everything was sent but the network has not shown it yet. Wait a moment: the market opens by itself once it does.";
export const OPEN_NOT_SHOWN_YET = "The risk rules were sent but the network has not shown them yet. No USDC was moved. Press Finish opening again in a moment.";
/** one opening at a time in this page, whichever screen it was started from (the network's own guard is claimOnce; this one spares the second prompt) */
export const openingNow = { busy: false };
export const OPENING_ELSEWHERE = "A market is being opened right now. Wait until it is done.";
/** a signed transaction refused because the node answering has not seen the one before it yet is sent again (the same bytes: it can land once at most) */
const LAG_TRIES = 8, LAG_MS = 1_500;

/** the wallet may add its own guard instructions; it must not have changed ours */
function sameInstructions(ours: Transaction, signed: Transaction): boolean {
  const guard = (t: Transaction) => t.instructions.filter((i) => i.programId.toBase58() !== LIGHTHOUSE_PROGRAM_ID && i.programId.toBase58() !== "ComputeBudget111111111111111111111111111111");
  const a = guard(ours), b = guard(signed);
  return a.length === b.length && a.every((x, i) => x.programId.equals(b[i].programId) && Buffer.from(x.data).equals(Buffer.from(b[i].data)) && x.keys.length === b[i].keys.length && x.keys.every((k, j) => k.pubkey.equals(b[i].keys[j].pubkey)));
}

export interface SignedBatch { send(i: number): Promise<string>; plans: EnginePlan[] }
/** one approval for all of `plans`. The first is simulated before the wallet opens (the others need it on chain first); each is preflighted again when it is sent. */
export async function signTogether(d: OpenDeps, plans: EnginePlan[]): Promise<SignedBatch> {
  const conn = d.ctx.conn, feePayer = d.wallet.publicKey;
  const fee = await getPriorityFee(conn);
  const build = (blockhash: string) => plans.map((p) => buildBatchTx({ instructions: p.instructions, computeUnits: ENGINE_TX_COMPUTE_UNITS, priorityFeeMicroLamports: fee, blockhash, feePayer }));
  await presimulateOrThrow(conn, build("11111111111111111111111111111111")[0]);
  const txs = build(await getFreshBlockhash(conn, true)); // fetched last: the whole batch has to land within its life (about a minute)
  const ours = build(txs[0].recentBlockhash!);
  const signed = await signAllCompat(d.wallet, txs);
  if (signed.length !== plans.length || !signed.every((t, i) => sameInstructions(ours[i], t))) throw new Error("The wallet returned different transactions from the ones shown. Nothing was sent.");
  signed.forEach((t, i) => { if (plans[i].signers.length) t.partialSign(...plans[i].signers); });
  return {
    plans,
    send: async (i) => {
      invalidateReads();
      try { return await broadcastSignedTx(conn, signed[i], { skipPreflight: signed[i].instructions.some((x) => x.programId.toBase58() === LIGHTHOUSE_PROGRAM_ID) }); }
      finally { invalidateReads(); }
    },
  };
}

/** the send of batch transaction `i`, with refusals named like every other step; `again` = the node may lag behind the transaction before this one */
async function sendStep(d: OpenDeps, b: SignedBatch, i: number, label: string): Promise<string> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sender = async () => {
    for (let n = 1; ; n++) {
      try { return await b.send(i); } catch (e) {
        // no signature on the error = refused before it was broadcast
        const sent = !!(e as { signature?: string }).signature;
        if (sent || isClaimed(e) || n >= LAG_TRIES || (isBlockhashExpiredError(e) && n >= 3)) throw e;
        await sleep(LAG_MS);
      }
    }
  };
  return (await runPlan({ ...d, sender }, label, async () => b.plans[i])).signature;
}

/** margins of a market that does not exist yet, from the launch inputs (what Core stores) */
export function openRefusals(a: { margins: MarketMargins; creator: PublicKey; open: OpenChoices; walletBalance: bigint }): EnableRefusal[] {
  return validateEnable({ market: a.margins, dials: defaultDials(a.margins, a.creator, a.open), lpAmount: a.open.lpAmount, walletBalance: a.walletBalance });
}
/** USDC an opening takes from the wallet */
export const openCost = (lpAmount: bigint): bigint => lpAmount + 2n * RX_DEPOSIT;

/** the two opening transactions: risk controller, then settlement accounts + liquidity. null = they do not fit the two packets (then the step-by-step flow runs) */
export async function planOpen(d: OpenDeps, a: { market: PublicKey; record: PublicKey | null; margins: MarketMargins; open: OpenChoices }): Promise<[EnginePlan, EnginePlan] | null> {
  const creator = d.wallet.publicKey;
  const risk = await planInitRisk(d.ctx, { creator, market: a.market, dials: defaultDials(a.margins, creator, a.open), record: a.record, claim: await claimOnce(d.ctx, creator, a.market, "risk") });
  const [cfg, lp] = risk.signers;
  const fund = await planReceiversAndProvide(d.ctx, { creator, cfg: cfg.publicKey, lpPortfolio: lp.publicKey, lpAmount: a.open.lpAmount, needLp: true, claim: await claimOnce(d.ctx, creator, a.market, "liquidity") });
  return fund.label === MERGED_LABEL ? [risk, fund] : null;
}

type Read = (ctx: OpenDeps["ctx"], market: PublicKey, wallet: PublicKey) => Promise<EnableChain>;
/** read until the market shows `want`; a failed read is a late answer. null = not shown in about 30 s */
async function waitFor(d: OpenDeps, market: PublicKey, want: (s: EnableChain) => boolean, read: Read): Promise<EnableChain | null> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < ENABLE_WAIT_TRIES; i++) {
    try { const s = await read(d.ctx, market, d.wallet.publicKey); if (want(s)) return s; } catch { /* late */ }
    await sleep(500);
  }
  return null;
}

/** what the page shows as done / in progress */
export type OpenStage = "create" | "price" | "risk" | "liquidity" | "ready";
type OnStage = (s: OpenStage, signature?: string) => void;

/**
 * Send what is left of a signed batch (from the risk controller on) and wait until the market reads ready. Nothing is prompted, and nothing more is sent after a failure.
 * The signed liquidity is for the risk controller of this batch. The market can have an older one that no claim refused (made by an earlier version of the app, in another tab):
 * so it goes out only once a read names ours as the market's own. Otherwise it is dropped and the market's own controller is used (`a`, step by step).
 */
async function finishBatch(d: OpenDeps, b: SignedBatch, from: number, a: EnableArgs, read: Read, on?: OnStage): Promise<EnableResult> {
  const signatures: string[] = [], market = a.market, ours = b.plans[b.plans.length - 2].created!;
  for (let i = from; i < b.plans.length; i++) {
    const liquidity = i === b.plans.length - 1;
    on?.(liquidity ? "liquidity" : "risk");
    if (liquidity) {
      const seen = await waitFor(d, market, (s) => s.stage !== "no-risk", read);
      if (!seen) throw new Error(OPEN_NOT_SHOWN_YET);
      if (!seen.cfgAddress?.equals(ours)) { const r = await enableTradingFlow(d, a, { read }); return { signatures: [...signatures, ...r.signatures], state: r.state }; }
    }
    signatures.push(await sendStep(d, b, i, liquidity ? "Adding your liquidity…" : "Setting the risk rules…").catch(plainSetupRefusal(liquidity ? "other" : "init-risk")));
  }
  on?.("ready");
  const st = await waitFor(d, market, (s) => s.stage === "ready", read);
  if (!st) throw new Error(OPEN_NOT_SHOWN);
  return { signatures, state: st };
}

/** a sender for runPlan that signs `plan` together with `rest` and sends only `plan`; `keep` receives the signed batch. An approval that took longer than the blockhash lives is asked for once more (nothing was sent). */
const signAndSendFirst = (d: OpenDeps, rest: EnginePlan[], keep: (b: SignedBatch) => void): NonNullable<AddonFlowDeps["sender"]> => async ({ plan }) => {
  for (let n = 1; ; n++) {
    const b = await signTogether(d, [plan, ...rest]);
    try { const sig = await b.send(0); keep(b); return sig; } catch (e) {
      if (n >= 2 || (e as { signature?: string }).signature || !isBlockhashExpiredError(e)) throw e;
    }
  }
};

/**
 * Open a market that exists already (a launch that was interrupted): one approval when nothing of the opening is on chain yet and the wallet can sign together,
 * else enableTradingFlow, which sends only what is missing.
 */
export async function openTradingFlow(d: OpenDeps, a: EnableArgs, deps: { read?: Read; paused?: boolean; onStage?: OnStage } = {}): Promise<EnableResult> {
  const read = deps.read ?? readEnableChain;
  if (canSignTogether(d.wallet) && !(deps.paused ?? LP_DEPOSIT_PAUSED) && d.wallet.publicKey.equals(a.creator)) {
    const st = await read(d.ctx, a.market, a.creator);
    if (st.stage === "ready") return { signatures: [], state: st };
    if (st.stage === "no-risk") {
      const bad = openRefusals({ margins: st.market, creator: a.creator, open: a, walletBalance: st.walletBalance });
      if (bad.length) throw new Error(bad.map((r) => r.text).join(" "));
      const plans = await planOpen(d, { market: a.market, record: a.record ?? null, margins: st.market, open: a });
      if (plans) {
        let batch: SignedBatch | undefined;
        deps.onStage?.("risk");
        const { signature } = await runPlan({ ...d, sender: signAndSendFirst(d, [plans[1]], (b) => { batch = b; }) }, "Setting the risk rules…", async () => plans[0]).catch(plainSetupRefusal("init-risk"));
        const r = await finishBatch(d, batch!, 1, a, read, deps.onStage);
        return { signatures: [signature, ...r.signatures], state: r.state };
      }
    }
  }
  return enableTradingFlow(d, a, deps);
}

/** the market of a launch whose opening did not finish: it exists, and Finish opening continues it */
export interface Unopened { market: PublicKey; record: PublicKey; open: OpenChoices }

/**
 * Create a market and open it. `resume` finishes a launch that stopped after its first step. An error after the market exists carries `unopened`:
 * openTradingFlow continues from there.
 */
export async function launchAndOpenFlow(d: OpenDeps, inputs: LaunchInputs, open: OpenChoices, o: { resume?: LaunchSession; store?: LaunchStore; read?: Read; onStage?: OnStage; retry?: <T>(run: (s: LaunchSession | undefined) => Promise<T>, first: LaunchSession | undefined) => Promise<T> } = {}): Promise<LaunchResult & { opened: EnableResult }> {
  if (LP_DEPOSIT_PAUSED) throw new Error(LP_DEPOSIT_PAUSED_LINE);
  const margins: MarketMargins = { imBps: inputs.imBps, mmBps: inputs.mmBps, tradeFeeBps: inputs.tradeFeeBps };
  const read = o.read ?? readEnableChain, on = o.onStage;
  // the money check comes before the first approval: a market nobody can open is worse than none
  const [usdc, sol] = await Promise.all([walletUsdc(d), d.ctx.conn.getBalance(d.wallet.publicKey, "confirmed")]);
  const bad = openRefusals({ margins, creator: d.wallet.publicKey, open, walletBalance: usdc });
  if (bad.length) throw new Error(bad.map((r) => r.text).join(" "));
  if (!o.resume && sol < LAUNCH_SOL_LAMPORTS) throw new Error(`Launching takes about ${LAUNCH_SOL_LAMPORTS / 1e9} SOL for the new accounts; this wallet holds ${(sol / 1e9).toFixed(3)}.`);
  let batch: SignedBatch | undefined;
  const second = canSignTogether(d.wallet) ? (s: LaunchSession): AddonFlowDeps["sender"] => async (x) => {
    on?.("price");
    const rest = await planOpen(d, { market: s.market.publicKey, record: s.record.publicKey, margins, open });
    return signAndSendFirst(d, rest ?? [], (b) => { batch = b.plans.length > 1 ? b : undefined; })(x);
  } : (): AddonFlowDeps["sender"] => { on?.("price"); return d.sender; }; // its own approval, like every step after it
  const run = (s: LaunchSession | undefined) => { if (!s?.done[0]) on?.("create"); return launchMarketFlow(d, inputs, s, o.store, second); };
  const r = await (o.retry ? o.retry(run, o.resume) : run(o.resume));
  const at: Unopened = { market: new PublicKey(r.market), record: new PublicKey(r.record), open };
  try {
    const args: EnableArgs = { ...open, market: at.market, record: at.record, creator: d.wallet.publicKey };
    const opened = batch ? await finishBatch(d, batch, 1, args, read, on) : await openTradingFlow(d, args, { read, onStage: on });
    return { ...r, signatures: [...r.signatures, ...opened.signatures], opened };
  } catch (e) {
    if (e && typeof e === "object") (e as { unopened?: Unopened }).unopened = at;
    throw e;
  }
}

/** rent of the seven new accounts and the two claims (0.036) and the fees of four transactions */
export const LAUNCH_SOL_LAMPORTS = 40_000_000;
const walletUsdc = (d: OpenDeps): Promise<bigint> =>
  d.ctx.conn.getTokenAccountBalance(getAssociatedTokenAddressSync(d.ctx.lean.deployment.quoteMint, d.wallet.publicKey), "confirmed").then((b) => BigInt(b.value.amount), () => 0n);
