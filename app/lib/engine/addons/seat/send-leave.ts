/**
 * "Send to wallet", as every page sends it. All of the money, a gain that the market owes and the closing of the account go in one transaction, so that the wallet is asked once and the account's
 * SOL comes back with the money. But others can make the chain refuse that, and what they spoilt is then left out, at once: Core closes only an empty account, and anybody may put an atom into one
 * (119): the same without the closing. A gain is paid by what the market has at that moment, and whoever has others settled first takes it out of the same money (108), or one of those settled in
 * front of it has closed (122): the person's own money alone. Others can spoil that once more, by paying the gain into the account in the very moment (122): then it is all the person's own, and the
 * fourth one goes through. The rest goes with a later press. A person's own "no", or an answer that got lost, is no refusal: then
 * nothing is asked a second time.
 */
import { EngineRefusal, errorCodeOf } from "../../send";
import { LEAN_TRANSIENT_ERRORS } from "../../lean";
import { PressChanged } from "../../press";
import { planLeave, type Leave } from "./plans";
import { GAIN_WAITS } from "./words";
import { isRefusedAfterSigning } from "@/lib/error-text";

const LOST = /may still land|did not say whether|confirmation timeout/i;
/** Core closes no account with money in it */
const NOT_EMPTY = 119, /** more than the account has free, a gain that is not there yet among it */ SHORT_OF = 108;
/** what the chain refused it with; null: it was no refusal of the chain, or the signed bytes had gone out more than once: then only the person opens the wallet again (THE RULE, lib/tx.ts) */
const refusedWith = (e: unknown): number | null => (e instanceof PressChanged || isRefusedAfterSigning(e) || LOST.test(e instanceof Error ? e.message : String(e)) ? null : (e instanceof EngineRefusal ? e.code : null) ?? errorCodeOf(e));

/** no more than so many plans with a gain in it go to the wallet in one press */
const MOST = 3;
/** `send`: plans, asks the wallet and sends, once each time it is called (it plans again by itself when the chain gave a reason that passes); `again`: not the first one any more */
export async function sendLeave<R>(a: Parameters<typeof planLeave>[0], send: (plan: () => Promise<Leave>, again: boolean) => Promise<R>): Promise<R> {
  let was = null as Leave | null, /** the closing is left out */ stays = false, /** the gain too */ own = false, gains = 0;
  const plan = async (): Promise<Leave> => {
    // asked for once more: the one before was refused. Only with a gain in it is that a reason to ask for less; a price that was too old passes by itself
    if (was?.others) { if (gains >= MOST) throw new Error(GAIN_WAITS); own ||= !stays || gains > 1; }
    was = null; const p = await planLeave({ ...a, ...(stays ? { stays } : {}), ...(own ? { own } : {}) }); if (p.others) gains++;
    return (was = p.kept === true && !stays ? { ...p, kept: "changed" } : p);
  };
  for (let again = false; ; again = true) {
    try { return await send(plan, again); } catch (e) {
      const code = refusedWith(e); if (!was || !(was.closes || was.others) || code === null) throw e;
      if (gains >= MOST) throw was.others && (code === SHORT_OF || LEAN_TRANSIENT_ERRORS.includes(code)) ? new Error(GAIN_WAITS, { cause: e }) : e; // it is the gain that the market cannot pay yet: no smaller amount would help
      if (code === NOT_EMPTY ? stays : !was.others && (own || LEAN_TRANSIENT_ERRORS.includes(code))) throw e; // nothing more to leave out, or it was sent again often enough (sendWithRetry)
      if (code === NOT_EMPTY) stays = true; else own = true;
    }
  }
}
