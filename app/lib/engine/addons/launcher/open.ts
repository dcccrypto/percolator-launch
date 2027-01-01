/**
 * Several transactions under one approval, sent one after the other: each goes out only after the one before it is confirmed, and nothing is sent after a failure.
 */
import { PACKET_DATA_SIZE, type Transaction } from "@solana/web3.js";
import { broadcastSignedTx, buildBatchTx, getFreshBlockhash, getPriorityFee, isBlockhashExpiredError, markNotBroadcast, presimulateOrThrow, signAllCompat, LIGHTHOUSE_PROGRAM_ID } from "@/lib/tx";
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

/** the bytes of the count that stands before a list */
const count = (n: number): number => (n < 128 ? 1 : n < 16_384 ? 2 : 3);
/** the bytes a transaction takes when it is sent, counted from its instructions: so one that is over the limit, which web3.js does not write, is measured too */
export function wireSize(t: Transaction): number {
  const keys = new Set<string>(), signers = new Set<string>(), payer = t.feePayer ?? t.signatures[0]?.publicKey;
  if (payer) { keys.add(payer.toBase58()); signers.add(payer.toBase58()); }
  let body = count(t.instructions.length);
  for (const i of t.instructions) {
    keys.add(i.programId.toBase58());
    for (const k of i.keys) { keys.add(k.pubkey.toBase58()); if (k.isSigner) signers.add(k.pubkey.toBase58()); }
    body += 1 + count(i.keys.length) + i.keys.length + count(i.data.length) + i.data.length;
  }
  return count(signers.size) + 64 * signers.size + 3 + count(keys.size) + 32 * keys.size + 32 + body;
}
/** the wallet made a step longer than may be sent. `steps`: which of those it was asked to sign together (0 = the first); null = it gave nothing back, or was asked for one */
export class TooLong extends Error { override name = "TooLong"; constructor(readonly steps: number[] | null) { super("Transaction too large: the wallet made it longer than may be sent."); } }
/** what web3.js says inside a wallet that cannot write out what it made, where TOO_LONG's words do not come */
export const OVERFLOW = /offset"? is out of (?:range|bounds)/i;
const fits = (t: Transaction): boolean => !Array.isArray(t?.instructions) || wireSize(t) <= PACKET_DATA_SIZE;
/** `wallet`, with what it gives back measured before anything else is done with it: a step that is too long is neither signed further nor sent, and neither is any signed with it */
export function measured<W extends BatchWallet>(wallet: W): W {
  const { signTransaction: one, signAllTransactions: all } = wallet;
  const ask = async <T>(f: () => Promise<T>): Promise<T> => { try { return await f(); } catch (e) { if (OVERFLOW.test(e instanceof Error ? e.message : String(e))) throw markNotBroadcast(new TooLong(null)); throw e; } };
  return {
    ...wallet, publicKey: wallet.publicKey,
    ...(one ? { signTransaction: async (t: Transaction) => { const r = await ask(() => one.call(wallet, t)); if (!fits(r)) throw markNotBroadcast(new TooLong(null)); return r; } } : {}),
    ...(all ? { signAllTransactions: async (ts: Transaction[]) => { const r = await ask(() => all.call(wallet, ts)), long = r.flatMap((t, i) => (fits(t) ? [] : [i])); if (long.length) throw markNotBroadcast(new TooLong(long)); return r; } } : {}),
  };
}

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
