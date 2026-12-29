"use client";
/** After a reload in the middle of a first order: its money is in the market and the order was never sent. Said once, in a notice that stays until it is read (seat/deposit-note.ts). */
import { useEffect } from "react";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { depositLeft, depositSaid, dropDeposit } from "@/lib/engine/addons/seat/deposit-note";
import { MONEY_BEHIND, MONEY_WAITS } from "@/lib/engine/addons/seat/words";
import { moneyText } from "../../kit/figures";
import { say } from "../../kit/toast";
import { knownNow } from "./LeftPress";

export const lostOrderText = (amount: bigint, buys: boolean, /** beside a position */ holds = false): [string, string] => [
  "The order was not sent.",
  `The page was loaded again before the order went out, so nothing was opened. ${amount > 0n ? (holds ? MONEY_BEHIND : MONEY_WAITS).replace("Your money", `Your ${moneyText(amount)}`) : `Press ${buys ? "Long" : "Short"} to send it.`}`];

export function useLostOrder(d: Pick<SeatDesk, "of" | "view" | "mayTrade" | "knows">): void {
  const of = d.of?.split("/").slice(0, 2).join("/") ?? null, v = d.view, capital = v?.account.capital, seq = v?.seat.seq;
  useEffect(() => {
    const n = of && d.knows ? depositLeft(of) : null; if (!of || !n) return;
    const s = depositSaid(n, v ? { capital: v.account.capital, seq: v.seat.seq } : v, d.mayTrade); if (!s) return;
    dropDeposit(of); if (s === "in") { knownNow(of); const [title, text] = lostOrderText(BigInt(n.amount), n.buys, !!v?.account.positions.length); say(title, "failed", text); }
  }, [of, d.knows, d.mayTrade, v === undefined, capital, seq]); // eslint-disable-line react-hooks/exhaustive-deps
}
