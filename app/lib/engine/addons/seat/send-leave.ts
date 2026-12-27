/**
 * "Send to wallet", as every page sends it. All of the money, a gain that the market owes and the closing of the account go in one transaction, so that the wallet is asked once and the account's
 * SOL comes back with the money. But others can make the chain refuse that, and what they spoilt is then left out, at once: Core closes only an empty account, and anybody may put an atom into one
 * (119): the same without the closing. A gain is paid by what the market has at that moment, and whoever has others settled first takes it out of the same money (108), or one of those settled in
 * front of it has closed (122): the person's own money alone, which nobody can make fail. The rest goes with a later press. A person's own "no", or an answer that got lost, is no refusal: then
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

/** `send`: plans, asks the wallet and sends, once each time it is called (it plans again by itself when the chain gave a reason that passes); `alone`: not the first one any more */
export async function sendLeave<R>(a: Parameters<typeof planLeave>[0], send: (plan: () => Promise<Leave>, alone: boolean) => Promise<R>): Promise<R> {
  let was = null as Leave | null;
  /** `why`: what the last one was refused with; undefined: there was none; null: a reason that passes */
  const plan = (why?: number) => { let code: number | null | undefined = why; return async (): Promise<Leave> => {
    const p = await planLeave(code === undefined ? a : { ...a, ...(code === NOT_EMPTY ? { stays: true } : { own: true }) });
    was = p.kept === true && code !== NOT_EMPTY ? { ...p, kept: "changed" } : p; code = null; return was;
  }; };
  /** only what others can spoil is asked for once more */
  const spoilt = (e: unknown): number => { const code = refusedWith(e); if (!was || !(was.closes || was.others) || code === null) throw e; return code; };
  try { return await send(plan(), false); } catch (e) {
    const code = spoilt(e); try { return await send(plan(code), true); } catch (x) { if (code !== NOT_EMPTY) throw x; return send(plan(spoilt(x)), true); }
  }
}
