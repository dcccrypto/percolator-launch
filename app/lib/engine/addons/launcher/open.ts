/**
 * Launch a market AND open it for trading in one press: 2 wallet approvals with a wallet that can sign several transactions at once, 3 otherwise.
 *   approval 1: create the market (record + market + LaunchMarket)
 *   approval 2: price feed + activate, then risk controller + liquidity (2 transactions, signed together, sent one after the other)
 * A transaction goes out only after the one before it is confirmed, and nothing is sent after a failure.
 * The liquidity travels in the same transaction as the risk controller, and the network allows one controller per market and creator: money moves once or not at all,
 * whatever other tabs or devices do. What is missing after an interruption is read from the chain (openTradingFlow), so any device can finish it.
 */
import { PublicKey, type Transaction } from "@solana/web3.js";
import { broadcastSignedTx, buildBatchTx, getFreshBlockhash, getPriorityFee, isBlockhashExpiredError, presimulateOrThrow, signAllCompat, LIGHTHOUSE_PROGRAM_ID } from "@/lib/tx";
import { isRefusedAfterSigning, markRefusedAfterSigning } from "@/lib/error-text";
import { BATCH_TX_COMPUTE_UNITS, refuseEnd } from "../../send";
import { PressChanged } from "../../press";
import { invalidateReads } from "../../poll";
import type { EnginePlan } from "../../types";
import { readAgain, runPlan, type AddonFlowDeps } from "../context";
import {
  defaultDials, openTradingFlow, plainSetupRefusal, planOpen, readEnableChain, readWalletQuote, refusalError, validateEnable, waitOpen,
  type EnableChain, type EnableChoices, type EnableRefusal, type EnableResult, type MarketMargins,
} from "../views/enable";
import { launchMarketFlow, type LaunchResult } from "./flows";
import type { LaunchInputs, LaunchSession } from "./plans";
import { clearLaunch, type LaunchStore } from "./store";

export type BatchWallet = AddonFlowDeps["wallet"] & { signAllTransactions?: (txs: Transaction[]) => Promise<Transaction[]> };
export type OpenDeps = Omit<AddonFlowDeps, "wallet"> & { wallet: BatchWallet };
/** what the creator chooses for opening the market */
export interface OpenChoices extends EnableChoices { lpAmount: bigint }

export const canSignTogether = (w: BatchWallet): boolean => !!w.signAllTransactions;
/** a signed transaction refused because the node answering has not seen the one before it yet is sent again (the same bytes: it can land once at most) */
const LAG_TRIES = 8, LAG_MS = 1_500;

/** the wallet may add its own guard instructions; it must not have changed ours */
function sameInstructions(ours: Transaction, signed: Transaction): boolean {
  const guard = (t: Transaction) => t.instructions.filter((i) => i.programId.toBase58() !== LIGHTHOUSE_PROGRAM_ID && i.programId.toBase58() !== "ComputeBudget111111111111111111111111111111");
  const a = guard(ours), b = guard(signed);
  return a.length === b.length && a.every((x, i) => x.programId.equals(b[i].programId) && Buffer.from(x.data).equals(Buffer.from(b[i].data)) && x.keys.length === b[i].keys.length && x.keys.every((k, j) => k.pubkey.equals(b[i].keys[j].pubkey)));
}

/** the network's own word on `plan`, before anybody is asked to sign. A network that does not answer holds nothing up */
export const testPlan = (d: OpenDeps, plan: EnginePlan): Promise<void> => presimulateOrThrow(d.ctx.conn, buildBatchTx({ instructions: plan.instructions, computeUnits: BATCH_TX_COMPUTE_UNITS, priorityFeeMicroLamports: 0, blockhash: "11111111111111111111111111111111", feePayer: d.wallet.publicKey }));

export interface SignedBatch { send(i: number): Promise<string>; plans: EnginePlan[]; /** sent without the node's own test (a wallet's guard is in it): then "block hash not found" does not say that it never went out */ blind?(i: number): boolean }
/** one approval for all of `plans`. The first (or `test` in its place) is simulated before the wallet opens (the others need it on chain first); each is preflighted again when it is sent. */
export async function signTogether(d: OpenDeps, plans: EnginePlan[], test: EnginePlan = plans[0]!): Promise<SignedBatch> {
  plans.forEach(refuseEnd);
  const conn = d.ctx.conn, feePayer = d.wallet.publicKey;
  const one = (p: EnginePlan, blockhash: string, fee: number) => buildBatchTx({ instructions: p.instructions, computeUnits: BATCH_TX_COMPUTE_UNITS, priorityFeeMicroLamports: fee, blockhash, feePayer }), build = (blockhash: string, fee: number) => plans.map((p) => one(p, blockhash, fee));
  const [txs, ours] = await readAgain(d, async () => {
    const fee = await getPriorityFee(conn);
    // the block hash is read beside the simulation (0.3 s): the whole batch has to land within its life (about a minute)
    const [blockhash] = await Promise.all([getFreshBlockhash(conn, true), presimulateOrThrow(conn, one(test, "11111111111111111111111111111111", fee))]);
    return [build(blockhash, fee), build(blockhash, fee)];
  });
  if (d.stopped?.()) throw new Error("Stopped. Nothing was sent.");
  const signed = await signAllCompat(d.wallet, txs);
  if (signed.length !== plans.length || !signed.every((t, i) => sameInstructions(ours[i], t))) throw new Error("The wallet returned different transactions from the ones shown. Nothing was sent.");
  signed.forEach((t, i) => { if (plans[i].signers.length) t.partialSign(...plans[i].signers); });
  const blind = (i: number) => signed[i].instructions.some((x) => x.programId.toBase58() === LIGHTHOUSE_PROGRAM_ID);
  return {
    plans, blind,
    send: async (i) => {
      d.press?.check();
      if (d.stopped?.()) throw new Error("Stopped. Nothing more was sent.");
      invalidateReads();
      try { return await broadcastSignedTx(conn, signed[i], { skipPreflight: blind(i) }); }
      finally { invalidateReads(); }
    },
  };
}

/** send transaction `i` of a signed batch, with refusals named like every other step */
export async function sendStep(d: OpenDeps, b: SignedBatch, i: number, label: string): Promise<string> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const sender = async () => {
    for (let n = 1; ; n++) {
      try { return await b.send(i); } catch (e) {
        // no signature on the error = refused before it was broadcast
        if (e instanceof PressChanged || (e as { signature?: string }).signature || isRefusedAfterSigning(e) || n >= LAG_TRIES || (isBlockhashExpiredError(e) && n >= 3) || d.stopped?.()) throw e;
        await sleep(LAG_MS);
        if (d.stopped?.()) throw e;
      }
    }
  };
  return (await runPlan({ ...d, sender }, label, async () => b.plans[i], 1)).signature;
}

/** margins of a market that does not exist yet, from the launch inputs (what Core stores) */
export function openRefusals(a: { margins: MarketMargins; creator: PublicKey; open: OpenChoices; walletBalance: bigint }): EnableRefusal[] {
  return validateEnable({ market: a.margins, dials: defaultDials(a.margins, a.creator, a.open), lpAmount: a.open.lpAmount, walletBalance: a.walletBalance });
}

type Read = (ctx: OpenDeps["ctx"], market: PublicKey, wallet: PublicKey) => Promise<EnableChain>;
/** what the page shows as done / in progress */
export type OpenStage = "create" | "price" | "liquidity" | "ready";
type OnStage = (s: OpenStage) => void;

/** a sender for runPlan that signs `plan` together with `rest` and sends only `plan`; `keep` receives the signed batch. An approval that took longer than the blockhash lives is asked for once more (nothing was sent). */
export const signAndSendFirst = (d: OpenDeps, rest: EnginePlan[], keep: (b: SignedBatch) => void, /** signTogether */ test?: EnginePlan): NonNullable<AddonFlowDeps["sender"]> => async ({ plan }) => {
  for (let n = 1; ; n++) {
    const b = await signTogether(d, [plan, ...rest], test);
    try { const sig = await b.send(0); keep(b); return sig; } catch (e) {
      if (isBlockhashExpiredError(e) && b.blind?.(0)) throw markRefusedAfterSigning(e as Error);
      if (n >= 2 || (e as { signature?: string }).signature || !isBlockhashExpiredError(e)) throw e;
    }
  }
};

/** the market of a launch whose opening did not finish: it exists, and Finish opening (openTradingFlow) continues it */
export interface Unopened { market: PublicKey; record: PublicKey; open: OpenChoices }

/** rent of the six new accounts and the fees of three transactions: 0.009 SOL measured, with room for a busy network */
export const LAUNCH_SOL_LAMPORTS = 15_000_000;

export interface LaunchOpenOptions {
  resume?: LaunchSession; store?: LaunchStore; read?: Read; onStage?: OnStage;
  /** how a refused launch step is repeated (retryOnStaleFeed in the page) */
  retry?: <T>(run: (s: LaunchSession | undefined) => Promise<T>, first: LaunchSession | undefined) => Promise<T>;
}
/** Create a market and open it. `resume` finishes a launch that stopped after its first step. An error after the market exists and has its price carries `unopened`. */
export async function launchAndOpenFlow(d: OpenDeps, inputs: LaunchInputs, open: OpenChoices, o: LaunchOpenOptions = {}): Promise<LaunchResult & { opened: EnableResult }> {
  const margins: MarketMargins = { imBps: inputs.imBps, mmBps: inputs.mmBps, tradeFeeBps: inputs.tradeFeeBps }, creator = d.wallet.publicKey;
  const read = o.read ?? readEnableChain, on = o.onStage;
  // finished in another tab or on another device meanwhile: say so, before any check on the wallet (its money has moved by then)
  if (o.resume) {
    const s = o.resume, now = await read(d.ctx, s.market.publicKey, creator).catch(() => null);
    if (now?.stage === "ready" && !now.closed) {
      if (o.store && d.ctx.dep.launcher) clearLaunch(o.store, d.ctx.dep.launcher.cfg, s);
      on?.("ready");
      return { market: s.market.publicKey.toBase58(), record: s.record.publicKey.toBase58(), adapterCfg: s.adapter.publicKey.toBase58(), signatures: s.signatures, session: s, opened: { signatures: [], state: now } };
    }
  }
  // the money check comes before the first approval: a market nobody can open is worse than none
  const [usdc, sol] = await readAgain(d, () => Promise.all([readWalletQuote(d.ctx, creator), d.ctx.conn.getBalance(creator, "confirmed")]));
  const bad = openRefusals({ margins, creator, open, walletBalance: usdc });
  if (bad.length) throw Object.assign(refusalError(bad), { beforeWallet: true });
  if (!o.resume && sol < LAUNCH_SOL_LAMPORTS) throw new Error(`Launching takes about ${LAUNCH_SOL_LAMPORTS / 1e9} SOL for the new accounts; this wallet holds ${(sol / 1e9).toFixed(3)}.`);
  let batch: SignedBatch | undefined;
  const second = (s: LaunchSession): AddonFlowDeps["sender"] => {
    if (!canSignTogether(d.wallet)) { on?.("price"); return d.sender; } // its own approval, like the step after it
    return async (x) => {
      on?.("price");
      const plan = await readAgain(d, () => planOpen(d.ctx, { creator, market: s.market.publicKey, record: s.record.publicKey, dials: defaultDials(margins, creator, open), lpAmount: open.lpAmount }));
      return signAndSendFirst(d, [plan], (b) => { batch = b; })(x);
    };
  };
  const run = (s: LaunchSession | undefined) => { if (!s?.done[0]) on?.("create"); return launchMarketFlow(d, inputs, s, o.store, second); };
  const r = await (o.retry ? o.retry(run, o.resume) : run(o.resume));
  const at: Unopened = { market: new PublicKey(r.market), record: new PublicKey(r.record), open };
  try {
    on?.("liquidity");
    let opened: EnableResult;
    if (batch) {
      const b: SignedBatch = batch;
      let signature: string | undefined;
      try { signature = await sendStep(d, b, 1, "Opening the market…").catch(plainSetupRefusal("init-risk")); } catch (e) {
        // the network opens a market once: a refusal here can mean another tab or device opened it first
        const now = await read(d.ctx, at.market, creator).catch(() => null);
        if (now?.stage !== "ready") throw e;
      }
      opened = { signatures: signature ? [signature] : [], state: await waitOpen(d, at.market, read) };
    } else opened = await openTradingFlow(d, { ...open, market: at.market, record: at.record, creator }, { read, priced: true });
    on?.("ready");
    return { ...r, signatures: [...r.signatures, ...opened.signatures], opened };
  } catch (e) {
    if (e && typeof e === "object") (e as { unopened?: Unopened }).unopened = at;
    throw e;
  }
}
