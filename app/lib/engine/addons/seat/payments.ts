/**
 * The payments to a wallet that are on their way, for every page and box at once: an order that opens does not count money that can still leave. hooks/lean/addons/useSeat.ts writes and asks.
 */
import { MONEY_ASKED, MONEY_GOING, MONEY_UNCLEAR, WALLET_SILENT, WALLET_UNSAID } from "./words";
import type { Press } from "@/lib/engine/press";
import { markNotBroadcast } from "@/lib/tx";

/** A payment to the wallet, from its press until its fate is known */
export interface Payment {
  /** its wallet is asked, has answered, sends by itself */ asked?: true; answered?: true; itself?: true;
  /** the press is over and its answer got lost */ lost?: true; sig?: string;
  /** past this it can not go any more: its blockhash has run out */ until: number;
  /** what was pressed is still on the screen and no close has taken its place: only then can what is not sent yet still be sent */ here: () => boolean;
  /** it follows a close by itself: it stands back for a new order while its wallet is not asked */ auto?: true;
  /** from now on it is not sent by this app: a wallet that is asked later is not opened, and what it signs later stays here */ stop: () => void;
}
/** by wallet and market, and kept by this module: every page and box that opens an order asks it, not only the one that made the payment. A reload forgets it */
export const payments = new Map<string, Map<Press, Payment>>();
/** how many orders that open have been pressed, by wallet and market: a close whose money has not gone yet pays nothing out after one of them, from whichever page or box */
export const opened = new Map<string, number>();
/** a transaction can land for about a minute after its blockhash; past twice that neither it nor a wallet's answer is waited for */
export const LEAVING_MS = 120_000;
/** `ours`: what comes back is sent by this app, so nothing goes out without it */
export const inTime = <T,>(answer: Promise<T>, ours: boolean): Promise<T> => new Promise<T>((ok, no) => {
  const t = setTimeout(() => no(ours ? markNotBroadcast(new Error(WALLET_SILENT)) : new Error(WALLET_UNSAID)), LEAVING_MS);
  answer.then((v) => { clearTimeout(t); ok(v); }, (e: unknown) => { clearTimeout(t); no(e); });
});
/**
 * What keeps an order from opening, in words; null = nothing, and every payment that can still be held back has been: it does not go after this order. `ask`: what the chain says of a signature, null = not decided.
 * `seen`: the page reads what the landed one left
 */
export async function inTheWay(of: string, ask: (sig: string) => Promise<{ err: unknown } | null>, seen: (sig: string) => Promise<unknown>): Promise<string | null> {
  const list = payments.get(of); if (!list) return null;
  for (const [p, x] of list) {
    if (Date.now() >= x.until) { list.delete(p); continue; }
    if (!x.lost) continue;
    const end = x.sig ? await ask(x.sig) : null; if (!end) return MONEY_UNCLEAR;
    list.delete(p); if (!end.err) await seen(x.sig!);
  }
  const all = [...list.values()], held = all.find((x) => x.lost || x.answered || (x.asked ? x.itself || x.here() : !x.auto && x.here()));
  if (held) return held.lost ? MONEY_UNCLEAR : held.answered ? MONEY_GOING : MONEY_ASKED;
  for (const x of all) x.stop(); // unsigned, on a page that is left (it may come back), or the automatic one of a close
  return null;
}
