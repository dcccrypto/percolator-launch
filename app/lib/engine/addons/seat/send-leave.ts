/**
 * "Send to wallet", as every page sends it. All of the money, a gain that the market owes and the closing of the account go in one transaction, so that the wallet is asked once and the account's
 * SOL comes back with the money. But others can make the chain refuse that: Core closes only an empty account, and anybody may put an atom into one (119); a gain is paid by what the market has at
 * that moment, and whoever has others settled first takes it out of the same money (108); one of those settled in front of it may have closed (122). So once the chain has refused it, the person's
 * own money is asked for alone, at once: nobody can make that fail. The gain and the empty account go with a later press. A person's own "no", or an answer that got lost, is no refusal: then
 * nothing is asked a second time.
 */
import { EngineRefusal, errorCodeOf } from "../../send";
import { PressChanged } from "../../press";
import { planLeave, type Leave } from "./plans";

const LOST = /may still land|did not say whether|confirmation timeout/i;
/** Core closes no account with money in it */
const NOT_EMPTY = 119;
/** what the chain refused it with; null: it was no refusal of the chain */
const refusedWith = (e: unknown): number | null => (e instanceof PressChanged || LOST.test(e instanceof Error ? e.message : String(e)) ? null : (e instanceof EngineRefusal ? e.code : null) ?? errorCodeOf(e));

/** `send`: plans, asks the wallet and sends, once each time it is called (it plans again by itself when the chain gave a reason that passes); `alone`: this is the second one */
export async function sendLeave<R>(a: Parameters<typeof planLeave>[0], send: (plan: () => Promise<Leave>, alone: boolean) => Promise<R>): Promise<R> {
  let was: Leave | null = null; const open = (p: Leave | null): boolean => !!p && (p.closes || !!p.others);
  const own = async (code: number | null) => { const p = await planLeave({ ...a, stays: true }); return p.kept === true && code !== NOT_EMPTY ? { ...p, kept: "changed" as const } : p; };
  try { return await send(async () => (was = open(was) ? await own(null) : await planLeave(a)), false); }
  catch (e) { const code = refusedWith(e); if (!open(was) || code === null) throw e; return send(() => own(code), true); }
}
