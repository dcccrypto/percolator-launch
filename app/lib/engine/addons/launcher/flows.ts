/**
 * Launcher flow: ONE `launchMarketFlow` = 3 wallet prompts (create+launch / feed + staker pool / activate).
 * The accounts are fixed in a LaunchSession so a failed step can be retried without losing the earlier ones; a refusal surfaces as EngineRefusal
 * (program error code + the decoded name). If a later step is refused the market already exists but stays unverified: the session keeps the keys so it can resume.
 */
import { runPlan, type AddonFlowDeps } from "../context";
import { buildLaunchPlans, launchEnv, newLaunchSession, type LaunchInputs, type LaunchSession } from "./plans";

export const LAUNCH_STEPS = 3;

export interface LaunchResult { market: string; record: string; adapterCfg: string; signatures: string[]; session: LaunchSession }

export async function launchMarketFlow(d: AddonFlowDeps, inputs: LaunchInputs, resume?: LaunchSession): Promise<LaunchResult> {
  const s = resume ?? newLaunchSession(inputs, d.wallet.publicKey);
  if (!s.creator.equals(d.wallet.publicKey)) throw new Error("this launch was started by another wallet");
  const env = await launchEnv(d.ctx);
  try {
    for (let k = 0; k < LAUNCH_STEPS; k++) {
      if (s.done[k]) continue;
      const plans = buildLaunchPlans(s, env);
      const { signature } = await runPlan(d, `${k + 1}/${LAUNCH_STEPS} ${plans[k].label}`, async () => plans[k]);
      s.done[k] = true; s.signatures.push(signature);
    }
  } catch (e) {
    if (e && typeof e === "object") (e as { session?: LaunchSession }).session = s; // the caller can resume from the step that failed
    throw e;
  }
  return { market: s.market.publicKey.toBase58(), record: s.record.publicKey.toBase58(), adapterCfg: s.adapter.publicKey.toBase58(), signatures: s.signatures, session: s };
}
export { newLaunchSession };
