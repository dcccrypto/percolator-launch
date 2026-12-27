/**
 * "Send to wallet", as every page sends it. All of the money and the closing of the account go in one transaction, so that the wallet is asked once and the account's SOL comes back with the
 * money. But Core closes only an empty account, and anybody may put money into one: a single atom of a stranger while the wallet's window is open, and the chain refuses the whole of it (119).
 * So once the chain has refused it, the money is asked for alone, at once: more money in the account cannot make that fail. The empty account goes with a later press. A person's own "no", or an
 * answer that got lost, is no refusal: then nothing is asked a second time.
 */
import { EngineRefusal, errorCodeOf } from "../../send";
import { PressChanged } from "../../press";
import { planLeave, type Leave } from "./plans";

const LOST = /may still land|did not say whether|confirmation timeout/i;
/** Core closes no account with money in it */
const NOT_EMPTY = 119;
/** what the chain refused it with; null: it was no refusal of the chain */
const refusedWith = (e: unknown): number | null => (e instanceof PressChanged || LOST.test(e instanceof Error ? e.message : String(e)) ? null : (e instanceof EngineRefusal ? e.code : null) ?? errorCodeOf(e));

/** `send`: plans, asks the wallet and sends, once each time it is called; `alone`: this is the second one */
export async function sendLeave<R>(a: Parameters<typeof planLeave>[0], send: (plan: () => Promise<Leave>, alone: boolean) => Promise<R>): Promise<R> {
  let closes = false;
  try { return await send(async () => { const p = await planLeave(a); closes = p.closes; return p; }, false); }
  catch (e) { const code = refusedWith(e); if (!closes || code === null) throw e; return send(async () => { const p = await planLeave({ ...a, stays: true }); return p.kept && code !== NOT_EMPTY ? { ...p, kept: "changed" as const } : p; }, true); }
}
