/**
 * What every add-on module needs: the connection, the base Lean adapter (deployment, client, error decoding) and the add-on manifest.
 * Add-on modules are plain functions over this context (plans = unsigned instruction bundles, reads = account decoders), so
 * each add-on lives in its own files and the engine adapter stays the single entry point.
 */
import type { Connection } from "@solana/web3.js";
import { markNotBroadcast, type WalletLike } from "@/lib/tx";
import type { PublicKey } from "@solana/web3.js";
import type { LeanAdapter } from "../lean";
import type { EnginePlan } from "../types";
import { sendWithRetry, sendPlan, errorCodeOf, EngineRefusal } from "../send";
import { addonErrorName, failingProgramOf, nameCompanionInLine } from "./errors";
import type { AddonDeployment } from "./deployment";
import { isBusyError } from "../friendly-error";
import { invalidateReads } from "../poll";

export interface AddonsContext { conn: Connection; lean: LeanAdapter; dep: AddonDeployment }

export interface AddonFlowDeps {
  ctx: AddonsContext;
  wallet: WalletLike & { publicKey: PublicKey };
  onStatus?: (message: string) => void;
  sender?: typeof sendPlan;
  sleep?: (ms: number) => Promise<void>;
  /** the user left the page, switched wallets or pressed stop: a wait must not end in a wallet prompt */
  stopped?: () => boolean;
}

const READ_AGAIN_MS = [1_000, 2_000, 4_000, 5_000];
/** What a step reads BEFORE the wallet opens, asked again while the RPC is busy (12 s in all): nothing is signed yet, so nothing can happen twice. Never put a send in here. */
export async function readAgain<T>(d: Pick<AddonFlowDeps, "onStatus" | "sleep" | "stopped">, read: () => Promise<T>): Promise<T> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; ; i++) {
    try { const r = await read(); if (i) d.onStatus?.("Preparing…"); return r; } catch (e) {
      if (i >= READ_AGAIN_MS.length || !isBusyError(e) || d.stopped?.()) throw e;
      d.onStatus?.("The network is busy. Trying again…");
      await sleep(READ_AGAIN_MS[i]);
      if (d.stopped?.()) throw e;
    }
  }
}

/** A reading that would refuse the press is looked at once more: money that has just come in is not in an answer that the app's RPC proxy repeats for a second. */
export async function lookTwice<T>(d: Pick<AddonFlowDeps, "onStatus" | "sleep" | "stopped">, read: () => Promise<T>, enough: (v: T) => boolean): Promise<T> {
  const v = await readAgain(d, read);
  if (enough(v)) return v;
  await (d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(1_500);
  invalidateReads();
  return readAgain(d, read);
}

/** the base adapter, but refusals from companion programs are named by their own tables */
const adapterFor = (ctx: AddonsContext) => ({
  isTransientError: (c: number | null) => ctx.lean.isTransientError(c),
  explainError: (e: unknown) => {
    const c = errorCodeOf(e), pid = failingProgramOf(e) ?? undefined;
    return (c !== null && addonErrorName(c, pid, ctx.dep)) || nameCompanionInLine(ctx.lean.explainError(e), pid, ctx.dep);
  },
});

export const STOPPED = "Stopped. Nothing more was sent.";
/** the wallet, which does not open once the user has left the page, switched wallets or pressed stop: checked at the moment it would open, for every step of every flow */
function untilStopped(d: AddonFlowDeps): AddonFlowDeps["wallet"] {
  const w = d.wallet, stopped = d.stopped;
  if (!stopped) return w;
  const guard = <A, T>(f: ((x: A) => Promise<T>) | undefined) => f && (async (x: A): Promise<T> => { if (stopped()) throw markNotBroadcast(new Error(STOPPED)); return f.call(w, x); });
  return { ...w, publicKey: w.publicKey, signTransaction: guard(w.signTransaction), signAndSendTransaction: guard(w.signAndSendTransaction) };
}

/** plan -> send (one wallet prompt per call), re-planning on the base adapter's transient refusals (`attempts` 1: the sender repeats by itself); refusals become EngineRefusal(code, name) */
export function runPlan(d: AddonFlowDeps, label: string, plan: () => Promise<EnginePlan>, attempts?: number) {
  d.onStatus?.(label);
  return sendWithRetry({
    adapter: adapterFor(d.ctx) as never, connection: d.ctx.conn, wallet: untilStopped(d), plan, sender: d.sender, sleep: d.sleep, attempts,
  });
}
export const mergePlans = (label: string, ...ps: EnginePlan[]): EnginePlan => ({
  label, instructions: ps.flatMap((p) => p.instructions), signers: ps.flatMap((p) => p.signers), created: ps.find((p) => p.created)?.created,
});
export { EngineRefusal };
