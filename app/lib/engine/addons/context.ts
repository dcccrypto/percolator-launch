/**
 * What every add-on module needs: the connection, the base Lean adapter (deployment, client, error decoding) and the add-on manifest.
 * Add-on modules are plain functions over this context (plans = unsigned instruction bundles, reads = account decoders), so
 * each add-on lives in its own files and the engine adapter stays the single entry point.
 */
import type { Connection } from "@solana/web3.js";
import type { WalletLike, simulateForGate } from "@/lib/tx";
import type { PublicKey } from "@solana/web3.js";
import type { LeanAdapter } from "../lean";
import type { EnginePlan } from "../types";
import { sendWithRetry, sendPlan, errorCodeOf, EngineRefusal } from "../send";
import { addonErrorName, failingProgramOf, nameCompanionInLine } from "./errors";
import type { AddonDeployment } from "./deployment";

export interface AddonsContext { conn: Connection; lean: LeanAdapter; dep: AddonDeployment }

export interface AddonFlowDeps {
  ctx: AddonsContext;
  wallet: WalletLike & { publicKey: PublicKey };
  onStatus?: (message: string) => void;
  sender?: typeof sendPlan;
  sleep?: (ms: number) => Promise<void>;
  /** a dry run of a transaction (tests give their own) */
  simulate?: typeof simulateForGate;
}

/** the base adapter, but refusals from companion programs are named by their own tables */
const adapterFor = (ctx: AddonsContext) => ({
  isTransientError: (c: number | null) => ctx.lean.isTransientError(c),
  explainError: (e: unknown) => {
    const c = errorCodeOf(e), pid = failingProgramOf(e) ?? undefined;
    return (c !== null && addonErrorName(c, pid, ctx.dep)) || nameCompanionInLine(ctx.lean.explainError(e), pid, ctx.dep);
  },
});

/** plan -> send (one wallet prompt per call), re-planning on the base adapter's transient refusals; refusals become EngineRefusal(code, name) */
export function runPlan(d: AddonFlowDeps, label: string, plan: () => Promise<EnginePlan>) {
  d.onStatus?.(label);
  return sendWithRetry({
    adapter: adapterFor(d.ctx) as never, connection: d.ctx.conn, wallet: d.wallet, plan, sender: d.sender, sleep: d.sleep,
  });
}
export const mergePlans = (label: string, ...ps: EnginePlan[]): EnginePlan => ({
  label, instructions: ps.flatMap((p) => p.instructions), signers: ps.flatMap((p) => p.signers), created: ps.find((p) => p.created)?.created,
});
export { EngineRefusal };
