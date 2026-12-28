"use client";

/**
 * What became of a press, once: the desk's own words (hooks/lean/addons/useSeat) go step by step into one toast. Nothing is decided or reworded here.
 * After a reload in the middle of an order the desk finds it again by itself, and the toast opens at the step it is at.
 */
import { useEffect, useRef } from "react";
import type { SeatDesk, SeatStatus } from "@/hooks/lean/addons/useSeat";
import { ASKED } from "@/lib/engine/addons/seat/words";
import { takeBack, waitForEnd } from "@/lib/engine/press-end";
import { orderToast, type OrderToast } from "../../kit/toast";

/** whether money moved, by what the desk itself says; null = it does not say, and then the toast tells the person to look first. "No money moved" is only ever said where the desk said as much */
export function moneyMoved(s: Pick<SeatStatus, "text" | "unsure" | "moved">): boolean | null {
  if (s.moved === false && !s.unsure) return false; // the desk knows that nothing left this browser
  if (s.unsure || /answer got lost|not shown your account|\bmay (still|have)\b/i.test(s.text)) return null;
  if (/deposit is in|money is in|part of your position is closed/i.test(s.text)) return true;
  if (/no money moved|nothing happened/i.test(s.text)) return false; // "This device may no longer trade. Nothing happened."
  if (/\bmay\b/i.test(s.text)) return null;
  return /\bnothing\b|^not enough (?:sol|usdc)\b|unchanged|did not take|not sent|refused|declined|rejected|cancell?ed|connect a wallet|still loading|no position here|smallest|fast trading is down|take no more of them/i.test(s.text) ? false : null;
}
const WHAT: Record<string, string> = { deposit: "Add money", withdraw: "To your wallet", close: "Close", ask: "Close with your wallet", settle: "Finish the close", drop: "Cancel the close", clear: "Clear the position", end: "End the market", remove: "Remove a device" };
/** the wallet has a window for these; an order of a browser that may trade, and a close through the servers, have none */
const signed = (d: Pick<SeatDesk, "busy" | "mayTrade">): boolean => d.busy !== "close" && !((d.busy === "buy" || d.busy === "sell") && d.mayTrade);
const took = (s: SeatStatus): string => (s.ms === undefined || / in \d/.test(s.text) ? "" : `${/[.!…]$/.test(s.text) ? "" : "."} In ${(s.ms / 1000).toFixed(1)} s.`);

/** a close with the wallet that is not filled yet: the toast waits with it this long, then the page alone says it */
const WAITS = 60_000;
/** all of ASKED stands beside the close; the toast has one line for it */
const ASKED_SHORT = "Asked. It fills at the next price, usually in 10 to 20 seconds.";
interface Open { t: OrderToast; busy: string | null; /** the wallet and market of its press */ of?: string | null; /** its last word */ last?: string; /** nothing more is to come */ over?: boolean; /** a close that is only asked for: its end is still to come */ waits?: ReturnType<typeof setTimeout>; /** this press closes: its money goes out in a second step */ closes?: boolean; /** it is closed: what was said of it, until the second step has ended */ shut?: { text: string; tx?: string; ms?: number }; /** the second step has begun */ paying?: boolean; /** no second step came */ alone?: ReturnType<typeof setTimeout> }
/** closes, whose money the desk sends on to the wallet by itself (thenOut) */
const CLOSING = new Set(["close", "settle", "clear", "end"]);
/** the desk reads the chain between the two steps; when nothing has followed by then, nothing will */
const FOLLOWS = 8_000;
/** a close and its pay-out are one press: "Closed 25% · $14.76 went to your wallet." */
const both = (s: SeatStatus): string => (s.closed !== undefined ? `Closed ${s.closed === 100 ? "all" : `${s.closed}%`} · ${s.text}` : /\bclosed?\b/i.test(s.text) ? s.text : `Closed. ${s.text}`);
/** the last word of a press, in its toast */
function finish(o: Open, s: SeatStatus): void {
  const { t } = o, text = o.paying ? both(s) : s.text;
  if (s.tone === "bad") t.fail(text, { moved: moneyMoved(s), tx: s.tx }); else t.done(`${text}${took({ ...s, text, ms: s.ms ?? (o.paying ? o.shut?.ms : undefined) })}`, { tx: s.tx });
}
/** closed, and nobody says any more what became of the second step: the close itself is what is known */
function endShut(o: Open): void { clearTimeout(o.alone); o.alone = undefined; if (o.shut && !o.over) { o.over = true; o.t.done(`${o.shut.text}${took({ tone: "good", ...o.shut })}`, { tx: o.shut.tx }); } }
/** `order`: what the order's button said, "Long RAY · $139". `market`: another one ends what was being said about the last */
export function useOrderToast(d: SeatDesk, name: string, order: () => string, market = name): void {
  const open = useRef<Open | null>(null), before = useRef<{ busy: string | null; status: SeatStatus | null }>({ busy: null, status: null }), /** what was pressed last: a close asked with the wallet can be on the chain before the page has said that it was asked, and its end belongs to that press */ pressed = useRef<string | null>(null);
  const { busy, status } = d;
  // another market, another wallet, or the page goes away: a close that is only asked for is told by its own page, and a press that is still out ends in its own toast (lib/engine/press-end)
  useEffect(() => () => {
    const o = open.current; open.current = null; pressed.current = null; before.current = { busy: null, status: null }; if (!o) return;
    if (o.waits) { clearTimeout(o.waits); o.t.dismiss(); }
    else if (o.shut && !o.paying) endShut(o);
    else if (!o.over) { if (o.of) waitForEnd<SeatStatus>(o.of, o, (s) => finish(o, s)); else if (o.shut) endShut(o); else o.t.dismiss(); }
  }, [market, d.of]);
  useEffect(() => {
    if (status?.told) { before.current = { busy, status }; return; }
    const was = before.current; before.current = { busy, status };
    const title = (b: string | null) => (b === "buy" || b === "sell" ? order() || `${b === "buy" ? "Long" : "Short"} ${name}` : b ? `${WHAT[b] ?? "Working"} · ${name}` : `Your order · ${name}`);
    if (busy) pressed.current = busy;
    // the money of a close: the toast of the close goes on
    const goesOn = busy === "withdraw" && busy !== was.busy && !!open.current?.shut && !open.current.over;
    if (goesOn) { const o = open.current!; clearTimeout(o.alone); o.alone = undefined; o.paying = true; o.busy = busy; }
    else if (busy && busy !== was.busy) { if (open.current) endShut(open.current); const back = d.of ? takeBack<Open>(d.of) : undefined; const name_ = title(busy); open.current = back ?? { t: orderToast(name_), busy, of: d.of, closes: CLOSING.has(busy) || ((busy === "buy" || busy === "sell") && /^Close (?!and )/.test(name_)) }; if (!back && !signed(d)) open.current.t.sent(); }
    // the desk may say its last word twice, once when the button is free and once when the press is over
    if (status && (status !== was.status || busy !== was.busy) && (busy || !open.current || open.current.last !== `${status.tone} ${status.text}`)) {
      const o = (open.current ??= { t: orderToast(title(busy ?? pressed.current)), busy }); o.last = `${status.tone} ${status.text}`;
      // "filled" is the servers' word, "confirmed" the chain's: the person has the position with the first
      clearTimeout(o.waits); o.waits = undefined;
      if (status.tone === "good" && status.was !== undefined) { o.t.sent(status.tx, status.text.replace(ASKED, ASKED_SHORT)); o.waits = setTimeout(() => o.t.dismiss(), WAITS); }
      else if (o.closes && !o.paying && (status.tone === "good" ? CLOSING.has(o.busy ?? "") || /^Closed\b/.test(status.text) : status.stage === "filled" || status.stage === "confirmed")) {
        // closed, and its money comes next: not over yet
        o.t.sent(status.tx, `${status.text}${took(status)}`);
        if (status.tone === "good") { o.shut = { text: status.text, tx: status.tx, ms: status.ms }; clearTimeout(o.alone); o.alone = setTimeout(() => endShut(o), FOLLOWS); }
      }
      else if (status.tone !== "busy") { o.over = true; finish(o, status); }
      else if (o.paying) o.t.sent(undefined, status.text);
      else if (status.stage === "filled" || status.stage === "confirmed") o.t.done(`${status.text}${took(status)}`, { tx: status.tx });
      else if (status.stage) o.t.sent(status.tx, status.stage === "held" ? status.text : undefined);
      else o.t.sign(status.text);
    }
    // it ended without a word: the wallet's window was closed
    if (!busy && was.busy && !status) open.current?.t.dismiss();
    // the button is free before the last word is said, and a close that is only asked for ends a while later: all of it belongs to the toast of its press, until the next press or another market
    if (!busy && !status && !open.current?.waits) open.current = null;
  }, [busy, status]); // eslint-disable-line react-hooks/exhaustive-deps
}
