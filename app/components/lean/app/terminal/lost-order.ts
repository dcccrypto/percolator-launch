"use client";
/** After a reload in the middle of a first order: the deposit (or only this browser's leave to trade) is in and nothing was opened: the order was not sent, or was sent and did not land. Said once, in a notice that stays until it is dismissed, the next press on the seat goes out, the account it was said of changes, or the page is left (seat/deposit-note.ts). */
import { useEffect, useRef, useState } from "react";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { depositLeft, depositSaid, dropDeposit, toldDeposit, unsayDeposit } from "@/lib/engine/addons/seat/deposit-note";
import { MONEY_BEHIND, MONEY_WAITS } from "@/lib/engine/addons/seat/words";
import { moneyText } from "../../kit/figures";
import { dismissToast, say } from "../../kit/toast";
import { knownNow } from "./LeftPress";

export const lostOrderText = (amount: bigint, buys: boolean, /** beside a position */ holds = false, /** the order went out before reload and did not land */ sent = false): [string, string] => [
  sent ? "The order did not go through." : "The order was not sent.",
  `${sent ? "The page was loaded again before the order finished, and nothing was opened." : "The page was loaded again before the order went out, so nothing was opened."} ${amount > 0n ? (holds ? MONEY_BEHIND : MONEY_WAITS).replace("Your money", `Your ${moneyText(amount)}`) : `Press ${buys ? "Long" : "Short"} to send it.`}`];

const ANSWER_MS = 5_000;

export function useLostOrder(d: Pick<SeatDesk, "of" | "view" | "mayTrade" | "knows" | "confirmed">): void {
  const of = d.of?.split("/").slice(0, 2).join("/") ?? null, v = d.view, capital = v?.account.capital, seq = v?.seat.seq, [tick, setTick] = useState(0), asked = useRef({ at: 0, times: 0, /** when the chain first had nothing */ empty: 0 }), /** the notice that is up, and the account that it was said of */ up = useRef<{ of: string; capital: bigint; seq: bigint } | null>(null);
  // It stays only while the page reads that account as it was: closed, other money or another order number takes it down. Nothing is asked of a node for that: what cannot be asked must not leave it up
  const down = () => { const n = up.current; up.current = null; if (n) unsayDeposit(n.of); };
  useEffect(() => { const n = up.current; if (n && v !== undefined && (!v || v.account.capital !== n.capital || v.seat.seq !== n.seq)) down(); }, [capital, seq, v === null]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => down, [of]); // eslint-disable-line react-hooks/exhaustive-deps -- another market, or the page is left: nothing watches it there
  useEffect(() => {
    const n = of && d.knows ? depositLeft(of) : null; if (!of || !n) return;
    if (asked.current.at !== n.at) asked.current = { at: n.at, times: 0, empty: 0 };
    let gone = false, t: ReturnType<typeof setTimeout> | undefined, late: ReturnType<typeof setTimeout> | undefined;
    const look = (ms: number) => { t = setTimeout(() => setTick((x) => x + 1), ms); };
    /* true: the chain has it and nothing has gone through on the seat since; "since": it has, and something has; false: no confirmed, error-free transaction, or no signature to ask about; null: it could not be asked */
    const question = n.sigs?.length ? new Promise<boolean | "since" | null>((res) => { // a node can take a question and never answer it: each one it is asked has its own time
      const wait = () => { if (gone) return; clearTimeout(late); late = setTimeout(() => res(null), ANSWER_MS); };
      wait(); d.confirmed(n.sigs!, wait).then(res, () => res(null));
    }) : Promise.resolve(false);
    void question.then((own) => {
      clearTimeout(late);
      // a press made while this was asked has dropped the note, or put its own there: nothing is said of the old one, and the new one stays
      if (gone || depositLeft(of)?.at !== n.at) return;
      if (own === "since") { dropDeposit(of); return; } // the money that is there can be somebody else's by now
      const a = asked.current; if (own === false) a.empty ||= performance.now(); else a.empty = 0;
      // "could not be asked" is not "not there", and one empty answer is not the last word: until then the note does not get old
      const sure = own === true || !n.sigs?.length || (own === false && performance.now() - a.empty >= 1_500);
      const s = depositSaid(n, v ? { capital: v.account.capital, seq: v.seat.seq } : v, d.mayTrade, sure ? Date.now() : Math.min(Date.now(), n.at), own === true);
      if (!s) {
        if (n.wait !== undefined && Date.now() < n.wait) look(n.wait - Date.now() + 50);
        else if (n.sigs?.length && own !== true) look(++a.times < 10 ? 2_000 : 15_000); // the chain may name it a little later, also when nothing on the page changes
        return;
      }
      dropDeposit(of); if (s === "in") { knownNow(of); const [title, text] = lostOrderText(BigInt(n.amount), n.buys, !!v?.account.positions.length, n.wait !== undefined); const id = say(title, "failed", text); toldDeposit(of, () => dismissToast(id)); up.current = { of, capital: v!.account.capital, seq: v!.seat.seq }; } // "in" is said of a seat that was read // over with the next press on this seat
    });
    return () => { gone = true; clearTimeout(t); clearTimeout(late); };
  }, [of, d.knows, d.mayTrade, v === undefined, capital, seq, tick]); // eslint-disable-line react-hooks/exhaustive-deps
}
