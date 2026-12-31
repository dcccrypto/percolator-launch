/**
 * Several transactions under one approval, sent one after the other: each goes out only after the one before it is confirmed, and nothing is sent after a failure.
 */
import type { Transaction } from "@solana/web3.js";
import { broadcastSignedTx, buildBatchTx, getFreshBlockhash, getPriorityFee, isBlockhashExpiredError, presimulateOrThrow, signAllCompat, LIGHTHOUSE_PROGRAM_ID } from "@/lib/tx";
import { isRefusedAfterSigning, markRefusedAfterSigning } from "@/lib/error-text";
import { BATCH_TX_COMPUTE_UNITS, refuseEnd } from "../../send";
import { PressChanged } from "../../press";
import { invalidateReads, noteSent } from "../../poll";
import type { EnginePlan } from "../../types";
import { readAgain, runPlan, type AddonFlowDeps } from "../context";

export type BatchWallet = AddonFlowDeps["wallet"] & { signAllTransactions?: (txs: Transaction[]) => Promise<Transaction[]> };
export type OpenDeps = Omit<AddonFlowDeps, "wallet"> & { wallet: BatchWallet };

export const canSignTogether = (w: BatchWallet): boolean => !!w.signAllTransactions;
/** a signed transaction refused because the node answering has not seen the one before it yet is sent again (the same bytes: it can land once at most) */
const LAG_TRIES = 8, LAG_MS = 1_500;
/** web3.js, a wallet or a node, of bytes that are more than a transaction may have: they went nowhere, and the same ones never will */
export const TOO_LONG = /transaction.*too (?:large|big)|encoding overruns/i;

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
      try { const sig = await broadcastSignedTx(conn, signed[i], { skipPreflight: blind(i) }); noteSent(); return sig; }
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
        if (e instanceof PressChanged || (e as { signature?: string }).signature || isRefusedAfterSigning(e) || TOO_LONG.test(e instanceof Error ? e.message : "") || n >= LAG_TRIES || (isBlockhashExpiredError(e) && n >= 3) || d.stopped?.()) throw e;
        await sleep(LAG_MS);
        if (d.stopped?.()) throw e;
      }
    }
  };
  return (await runPlan({ ...d, sender }, label, async () => b.plans[i], 1)).signature;
}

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
