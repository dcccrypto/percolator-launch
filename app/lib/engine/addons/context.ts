/**
 * What every add-on module needs: the connection, the base Lean adapter (deployment, client, error decoding) and the add-on manifest.
 * Add-on modules are plain functions over this context (plans = unsigned instruction bundles, reads = account decoders), so
 * each add-on lives in its own files and the engine adapter stays the single entry point.
 */
import type { Connection } from "@solana/web3.js";
import type { WalletLike } from "@/lib/tx";
import { STOPPED, untilStopped } from "../stopped";
import type { PublicKey } from "@solana/web3.js";
import type { LeanAdapter } from "../lean";
import type { Press } from "../press";
import type { EnginePlan } from "../types";
import { sendWithRetry, sendPlan, errorCodeOf, EngineRefusal } from "../send";
import { addonErrorName, failingProgramOf, nameCompanionInLine } from "./errors";
import type { AddonDeployment } from "./deployment";
import { isBusyError } from "../friendly-error";
import { invalidateReads } from "../poll";
import { APPROVED, PREPARING, WALLET_ASKED, asksWallet, tellAsked } from "../wallet-words";

export interface AddonsContext { conn: Connection; lean: LeanAdapter; dep: AddonDeployment }

export interface AddonFlowDeps {
  ctx: AddonsContext;
  wallet: WalletLike & { publicKey: PublicKey };
  onStatus?: (message: string) => void;
  sender?: typeof sendPlan;
  sleep?: (ms: number) => Promise<void>;
  /** the user left the page, switched wallets or pressed stop: a wait must not end in a wallet prompt */
  stopped?: () => boolean;
  /** the press this flow was started by (lib/engine/press.ts); its wallet is `wallet` */
  press?: Press;
}

const READ_AGAIN_MS = [1_000, 2_000, 4_000, 5_000];
/** What a step reads BEFORE the wallet opens, asked again while the RPC is busy (12 s in all): nothing is signed yet, so nothing can happen twice. Never put a send in here. */
export async function readAgain<T>(d: Pick<AddonFlowDeps, "onStatus" | "sleep" | "stopped">, read: () => Promise<T>): Promise<T> {
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; ; i++) {
    try { const r = await read(); if (i) d.onStatus?.(PREPARING); return r; } catch (e) {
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

export { STOPPED };

/**
 * plan -> send (one wallet prompt per call), re-planning on the base adapter's transient refusals (`attempts` 1: the sender repeats by itself); refusals become EngineRefusal(code, name).
 * The wallet is named while it is asked, and at no other time. A label that sends the person there is said at that moment; until then the press is being prepared, also when it is planned a second time.
 * Any other label ("Adding to your vault…") stands before and after, and the wallet's own line between.
 * A press that no longer holds is stopped by its own wallet before that one opens: then nobody is sent there.
 */
export function runPlan(from: AddonFlowDeps, label: string, make: () => Promise<EnginePlan>, attempts?: number) {
  const say = from.onStatus, named = asksWallet(label), [before, asked, after] = named ? [PREPARING, label, APPROVED] : [label, WALLET_ASKED, label];
  const d = say ? { ...from, wallet: tellAsked(from.wallet, () => { if (!from.press?.changed()) say(asked); }, () => say(after)) } : from, plan = say && named ? () => { say(before); return make(); } : make;
  if (!named) say?.(label);
  return sendWithRetry({
    // a press's wallet checks itself, and says what changed
    adapter: adapterFor(d.ctx) as never, connection: d.ctx.conn, wallet: d.press ? d.wallet : untilStopped(d.wallet, d.stopped), plan, sender: d.sender, sleep: d.sleep, attempts, check: d.press ? () => d.press!.check() : undefined,
  });
}
export const mergePlans = (label: string, ...ps: EnginePlan[]): EnginePlan => ({
  label, instructions: ps.flatMap((p) => p.instructions), signers: ps.flatMap((p) => p.signers), created: ps.find((p) => p.created)?.created,
});
export { EngineRefusal };
