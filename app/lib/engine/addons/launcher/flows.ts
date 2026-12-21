/**
 * Launcher flow: ONE `launchMarketFlow` = 2 wallet prompts (create+launch / oracle + staker pool + crank + activate in ONE transaction).
 * The accounts are fixed in a LaunchSession so a failed step can be retried without losing the earlier ones; a refusal surfaces as EngineRefusal
 * (program error code + the decoded name). If a later step is refused the market already exists but stays unverified: the session keeps the keys so it can resume.
 */
import { runPlan, type AddonFlowDeps } from "../context";
import { reconcileLaunch, saveLaunch, clearLaunch, type LaunchStore } from "./store";
import { buildLaunchPlans, launchEnv, newLaunchSession, LAUNCH_STEPS, type LaunchInputs, type LaunchSession } from "./plans";
export { LAUNCH_STEPS };
import { EngineRefusal } from "../../send";

/** Core / OracleAdapter 300 (feedStale): the Pyth feed is older than the 60 s freshness clause. Devnet's sponsored feeds go quiet for minutes; nothing is lost and the step can simply be repeated. */
export const staleFeedLaunchLine = (e: unknown): string | null =>
  e instanceof EngineRefusal && e.code === 300
    ? "The price feed has not updated in the last 60 seconds, so this step was refused and nothing was changed. The feed updates on its own: press Finish launch again in a minute."
    : null;

export const STALE_RETRY_MS = 5_000;
export const STALE_RETRY_MAX_MS = 180_000;
export interface StaleWait { attempt: number; nextAt: number; giveUpAt: number }
/**
 * Run a launch step; when it is refused for a stale feed (300; the refusal comes from the simulation, before any wallet prompt) wait `intervalMs`
 * and run it again with the session the failed run returned, until `maxMs` is used up or `cancelled()`. Any other error, and the last stale one, is thrown.
 */
export async function retryOnStaleFeed<T>(run: (s: LaunchSession | undefined) => Promise<T>, first: LaunchSession | undefined, o: {
  sleep: (ms: number) => Promise<void>; cancelled: () => boolean; onWait?: (w: StaleWait | null) => void; intervalMs?: number; maxMs?: number; now?: () => number;
}): Promise<T> {
  const interval = o.intervalMs ?? STALE_RETRY_MS, max = o.maxMs ?? STALE_RETRY_MAX_MS, now = o.now ?? Date.now, start = now();
  let s = first, n = 0;
  for (;;) {
    try { const r = await run(s); o.onWait?.(null); return r; } catch (e) {
      if (staleFeedLaunchLine(e) === null || o.cancelled() || now() - start + interval > max) { o.onWait?.(null); throw e; }
      s = (e as { session?: LaunchSession }).session ?? s; n++;
      const t = now(); o.onWait?.({ attempt: n, nextAt: t + interval, giveUpAt: start + max });
      await o.sleep(interval);
      o.onWait?.(null); // the retry itself is running now (simulation, then the wallet prompt): not "waiting" any more
      if (o.cancelled()) throw e;
    }
  }
}

/** the system program refusing to create an account whose address already holds lamports (someone sent funds to it): "Allocate: account Address { .. } already in use" / custom error 0 */
export function isAddressInUse(e: unknown): boolean {
  for (let o: unknown = e, i = 0; o && i < 6; i++, o = (o as { cause?: unknown }).cause) {
    const x = o as { message?: unknown; logs?: unknown };
    const text = [typeof x.message === "string" ? x.message : "", ...(Array.isArray(x.logs) ? x.logs.map(String) : [])].join("\n");
    if (/already in use/i.test(text)) return true;
  }
  return false;
}
export const ADDRESS_IN_USE_LINE = "One of the new market's addresses already holds funds (someone sent it lamports), so it cannot be created. Nothing was lost and nothing was changed: press Launch market again and the launch starts over with fresh addresses.";

const RECHECK_WAIT_MS = 1500;
export interface LaunchResult { market: string; record: string; adapterCfg: string; signatures: string[]; session: LaunchSession }

export async function launchMarketFlow(d: AddonFlowDeps, inputs: LaunchInputs, resume?: LaunchSession, store?: LaunchStore): Promise<LaunchResult> {
  const s = resume ?? newLaunchSession(inputs, d.wallet.publicKey);
  if (!s.creator.equals(d.wallet.publicKey)) throw new Error("this launch was started by another wallet");
  const env = await launchEnv(d.ctx, d.wallet.publicKey), cfgKey = env.cfgKey;
  if (resume) await reconcileLaunch(d.ctx.conn, s, env.launcher); // the chain decides what already landed
  if (store) saveLaunch(store, cfgKey, s); // before step 1: the keys it needs survive a reload
  const runSteps = async () => {
    for (let k = 0; k < LAUNCH_STEPS; k++) {
      if (s.done[k]) continue;
      const plans = buildLaunchPlans(s, env);
      const { signature } = await runPlan(d, `${k + 1}/${LAUNCH_STEPS} ${plans[k].label}`, async () => plans[k]);
      s.done[k] = true; s.signatures.push(signature);
      if (store) saveLaunch(store, cfgKey, s);
    }
  };
  try {
    try { await runSteps(); } catch (e) {
      // "already in use" on step 1 can be our OWN record (step 1 landed but the earlier read lagged): look again, and carry on with step 2 if it is ours
      if (!(!s.done[0] && isAddressInUse(e))) throw e;
      // the read that said "in use" may have seen the record at a different commitment than ours: look at processed and confirmed, and once more after a short wait
      const look = async () => { await reconcileLaunch(d.ctx.conn, s, env.launcher, "processed"); if (!s.done[0]) await reconcileLaunch(d.ctx.conn, s, env.launcher, "confirmed"); };
      await look();
      if (!s.done[0]) { await (d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(RECHECK_WAIT_MS); await look(); }
      if (!s.done[0]) throw e;
      if (store) saveLaunch(store, cfgKey, s);
      await runSteps();
    }
    if (store) clearLaunch(store, cfgKey, s);
  } catch (e) {
    // step 1 cannot land with these keys (the record / market address holds something else, e.g. dusted): drop the stored session so the next launch starts over with new keys, and say so in plain words
    if (!s.done[0] && isAddressInUse(e)) {
      if (store) clearLaunch(store, cfgKey, s);
      throw Object.assign(new Error(ADDRESS_IN_USE_LINE, { cause: e }), { session: undefined });
    }
    if (e && typeof e === "object") (e as { session?: LaunchSession }).session = s; // the caller can resume from the step that failed
    throw e;
  }
  return { market: s.market.publicKey.toBase58(), record: s.record.publicKey.toBase58(), adapterCfg: s.adapter.publicKey.toBase58(), signatures: s.signatures, session: s };
}
export { newLaunchSession };
