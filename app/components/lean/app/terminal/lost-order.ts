"use client";
/** After a reload in the middle of a first order: its money is in the market and the order was never sent. Said once, in a notice that stays until it is read (seat/deposit-note.ts). */
import { useEffect, useState } from "react";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { depositLeft, depositSaid, dropDeposit } from "@/lib/engine/addons/seat/deposit-note";
import { MONEY_BEHIND, MONEY_WAITS } from "@/lib/engine/addons/seat/words";
import { moneyText } from "../../kit/figures";
import { say } from "../../kit/toast";
import { knownNow } from "./LeftPress";

export const lostOrderText = (amount: bigint, buys: boolean, /** beside a position */ holds = false, /** the order went out before reload and did not land */ sent = false): [string, string] => [
  sent ? "The order did not go through." : "The order was not sent.",
  `${sent ? "The page was loaded again before the order finished, and nothing was opened." : "The page was loaded again before the order went out, so nothing was opened."} ${amount > 0n ? (holds ? MONEY_BEHIND : MONEY_WAITS).replace("Your money", `Your ${moneyText(amount)}`) : `Press ${buys ? "Long" : "Short"} to send it.`}`];

export function useLostOrder(d: Pick<SeatDesk, "of" | "view" | "mayTrade" | "knows" | "confirmed">): void {
  const of = d.of?.split("/").slice(0, 2).join("/") ?? null, v = d.view, capital = v?.account.capital, seq = v?.seat.seq, [tick, setTick] = useState(0);
  useEffect(() => {
    const n = of && d.knows ? depositLeft(of) : null; if (!of || !n) return;
    let gone = false, t: ReturnType<typeof setTimeout> | undefined;
    const look = (ms: number) => { t = setTimeout(() => setTick((x) => x + 1), ms); };
    void (n.sigs?.length ? d.confirmed(n.sigs).catch(() => false) : Promise.resolve(false)).then((own) => {
      if (gone) return;
      const s = depositSaid(n, v ? { capital: v.account.capital, seq: v.seat.seq } : v, d.mayTrade, Date.now(), own);
      if (!s) {
        if (n.wait !== undefined && Date.now() < n.wait) look(n.wait - Date.now() + 50);
        else if (n.sigs?.length && !own) look(2_000); // the chain may name it a little later, also when nothing on the page changes
        return;
      }
      dropDeposit(of); if (s === "in") { knownNow(of); const [title, text] = lostOrderText(BigInt(n.amount), n.buys, !!v?.account.positions.length, n.wait !== undefined); say(title, "failed", text); }
    });
    return () => { gone = true; clearTimeout(t); };
  }, [of, d.knows, d.mayTrade, v === undefined, capital, seq, tick]); // eslint-disable-line react-hooks/exhaustive-deps
}
