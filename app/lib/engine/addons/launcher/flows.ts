/**
 * Create a market: two transactions (create + launch / price feed + first price + activate).
 * The accounts are fixed in a LaunchSession so a failed step can be retried without losing the earlier one; a refusal surfaces as EngineRefusal (program error code +
 * the decoded name). If the second one is refused the market exists without a price: the session keeps the key so it can resume.
 */
import { readAgain, runPlan, type AddonFlowDeps } from "../context";
import { launchClosed, reconcileLaunch, saveLaunch, clearLaunch, type LaunchStore } from "./store";
import { buildLaunchPlans, launchEnv, newLaunchSession, LAUNCH_STEPS, type LaunchInputs, type LaunchSession } from "./plans";
export { LAUNCH_STEPS };
import { EngineRefusal } from "../../send";
import { isRefusedAfterSigning } from "@/lib/error-text";

/** Core / OracleAdapter 300 (feedStale): the Pyth feed is older than the 60 s freshness clause. Devnet's sponsored feeds go quiet for minutes; nothing is lost and the step can simply be repeated. */
export const staleFeedLaunchLine = (e: unknown): string | null =>
  e instanceof EngineRefusal && e.code === 300
    ? "The price feed has not updated in the last 60 seconds, so this step was refused and nothing was changed. The feed updates on its own: press Finish launch again in a minute."
    : null;

/**
 * The refusals a creator can actually meet, in plain words (nothing was changed: the program refused before it wrote). null = no plain line, show the decoded one.
 * 3xx adapter, 1xx Core, 9xx / 11xx Launcher.
 */
const PLAIN_REFUSALS: Record<number, string> = {
  301: "The price sources disagree by too much right now, so the price was not accepted. Press Finish launch again in a minute.",
  103: "The market rejected one of the settings (margins, fees, price move, open interest cap or price age). Check the numbers and try again.",
  104: "The price moved further than one update allows. Press Finish launch again in a moment.",
  106: "The market's price is too old for this step. Wait for a fresh price, then try again.",
  107: "Not enough margin for this.",
  108: "Not enough funds: check your SOL and token balances.",
  114: "This is above the market's open interest cap.",
  906: "The trading fee is below this launcher's minimum.",
  907: "The launcher rejected one of the settings. Check the numbers and try again.",
  1134: "The price is too small for this price move. Use a larger max price move.",
};
export const launchRefusalLine = (e: unknown): string | null =>
  staleFeedLaunchLine(e) ?? (e instanceof EngineRefusal && e.code !== null && PLAIN_REFUSALS[e.code] ? `${PLAIN_REFUSALS[e.code]} (${e.code})` : null);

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
      if (staleFeedLaunchLine(e) === null || isRefusedAfterSigning(e) || o.cancelled() || now() - start + interval > max) { o.onWait?.(null); throw e; }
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
/** after such an error the transaction may still be on its way (lib/tx.ts says so in these words); any other error means step 1 was refused or never sent */
export const mayStillLand = (e: unknown): boolean => /may still land|did not say whether|confirmation timeout/i.test(e instanceof Error ? e.message : String(e));
export const LAUNCH_CLOSED = "This market was closed before it opened (anyone can do that when it has no price for about 10 minutes). None of your USDC went in. You can launch a new one.";
export interface LaunchResult { market: string; record: string; adapterCfg: string; signatures: string[]; session: LaunchSession }

/** `second`: how step 2 is signed and sent (the one-press launch signs the opening together with it) */
export async function launchMarketFlow(d: AddonFlowDeps, inputs: LaunchInputs, resume?: LaunchSession, store?: LaunchStore, second?: (s: LaunchSession) => AddonFlowDeps["sender"]): Promise<LaunchResult> {
  const s = resume ?? newLaunchSession(inputs, d.wallet.publicKey);
  if (!s.creator.equals(d.wallet.publicKey)) throw new Error("this launch was started by another wallet");
  const env = await readAgain(d, () => launchEnv(d.ctx, d.wallet.publicKey)), cfgKey = env.cfgKey;
  if (resume) await readAgain(d, () => reconcileLaunch(d.ctx.conn, s, env.launcher)); // the chain decides what already landed
  if (resume && !s.done[1] && await readAgain(d, () => launchClosed(d.ctx.conn, s))) {
    if (store) clearLaunch(store, cfgKey, s); // it can never be finished: stop offering it
    throw new Error(LAUNCH_CLOSED);
  }
  if (store) saveLaunch(store, cfgKey, s); // before step 1: the keys it needs survive a reload
  const runSteps = async () => {
    for (let k = 0; k < LAUNCH_STEPS; k++) {
      if (s.done[k]) continue;
      const plans = buildLaunchPlans(s, env);
      // step 1 is stored as unsettled BEFORE the prompt, so a page closed while it is in flight does not offer a fresh launch
      const before = s.unsettled;
      if (k === 0) { s.unsettled = before ?? { until: null }; if (store) saveLaunch(store, cfgKey, s); }
      let signature: string;
      try { ({ signature } = await runPlan(k === 1 && second ? { ...d, sender: second(s) } : d, `${k + 1}/${LAUNCH_STEPS} ${plans[k].label}`, async () => plans[k])); } catch (e) {
        // a refused retry says nothing about an earlier send: that one stays unsettled
        if (k === 0) { s.unsettled = mayStillLand(e) ? { until: null } : before; if (store) saveLaunch(store, cfgKey, s); }
        throw e;
      }
      s.done[k] = true; s.signatures.push(signature); delete s.unsettled;
      if (store) saveLaunch(store, cfgKey, s);
    }
  };
  try {
    try { await runSteps(); } catch (e) {
      // "already in use" on step 1 can be our OWN record (step 1 landed but the earlier read lagged): look again, and carry on with step 2 if it is ours
      if (!(!s.done[0] && isAddressInUse(e))) throw e;
      // the read that said "in use" may have seen the record at a different commitment than ours: look at processed and confirmed, and once more after a short wait
      const look = async () => { await reconcileLaunch(d.ctx.conn, s, env.launcher, "processed"); if (!s.done[0]) await reconcileLaunch(d.ctx.conn, s, env.launcher); };
      await look();
      if (!s.done[0]) { await (d.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms))))(RECHECK_WAIT_MS); await look(); }
      if (!s.done[0]) throw e;
      if (store) saveLaunch(store, cfgKey, s);
      await runSteps();
    }
    if (store) clearLaunch(store, cfgKey, s);
  } catch (e) {
    // step 1 cannot land with these keys (the record / market address holds something else, e.g. dusted): drop the stored session so the next launch starts over with new keys, and say so in plain words
    // (not while an earlier send is unsettled: the address may be in use by that very transaction)
    if (!s.done[0] && !s.unsettled && isAddressInUse(e)) {
      if (store) clearLaunch(store, cfgKey, s);
      throw Object.assign(new Error(ADDRESS_IN_USE_LINE, { cause: e }), { session: undefined });
    }
    if (e && typeof e === "object") (e as { session?: LaunchSession }).session = s; // the caller can resume from the step that failed
    throw e;
  }
  return { market: s.market.publicKey.toBase58(), record: s.record.publicKey.toBase58(), adapterCfg: s.adapter.publicKey.toBase58(), signatures: s.signatures, session: s };
}
export { newLaunchSession };
