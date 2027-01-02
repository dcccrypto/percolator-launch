"use client";

/**
 * What became of a press, once: the desk's own words (hooks/lean/addons/useSeat) go step by step into one toast. Nothing is decided or reworded here.
 * After a reload in the middle of an order the desk finds it again by itself, and the toast opens at the step it is at.
 */
import { useEffect, useRef } from "react";
import type { SeatDesk, SeatStatus } from "@/hooks/lean/addons/useSeat";
import { ASKED } from "@/lib/engine/addons/seat/words";
import { takeBack, waitForEnd } from "@/lib/engine/press-end";
import { dropPress, keepPress } from "@/lib/engine/press-left";
import { PREPARING } from "@/lib/engine/wallet-words";
import { dismissToast, orderToast, say, type OrderToast } from "../../kit/toast";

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
const took = (s: SeatStatus): string => (s.ms === undefined || / in \d/.test(s.text) ? "" : `${/[.!…]$/.test(s.text) ? "" : "."} In ${(s.ms / 1000).toFixed(1)} s.`);

/** a close with the wallet that is not filled yet: the toast waits with it this long, then the page alone says it */
const WAITS = 60_000;
/** all of ASKED stands beside the close; the toast has one line for it */
const ASKED_SHORT = "Asked. It fills at the next price, usually in 10 to 20 seconds.";
interface Open { t: OrderToast; busy: string | null; /** the wallet and market of its press */ of?: string | null; /** its last word */ last?: string; /** nothing more is to come */ over?: boolean; /** a close that is only asked for: its end is still to come */ waits?: ReturnType<typeof setTimeout> }
/** the last word of a press, in its toast */
function finish(t: OrderToast, s: SeatStatus): void { if (s.tone === "bad") t.fail(s.text, { moved: moneyMoved(s), tx: s.tx }); else t.done(`${s.text}${took(s)}`, { tx: s.tx }); }
/** `order`: what the order's button said, "Long RAY · $139". `market`: another one ends what was being said about the last */
export function useOrderToast(d: SeatDesk, name: string, order: () => string, market = name): void {
  const open = useRef<Open | null>(null), before = useRef<{ busy: string | null; status: SeatStatus | null }>({ busy: null, status: null }), /** what was pressed last: a close asked with the wallet can be on the chain before the page has said that it was asked, and its end belongs to that press */ pressed = useRef<string | null>(null);
  const { busy, status } = d;
  /** the line about a press that was not made, until the next press or another market */
  const aside = useRef<{ id: string; of: SeatStatus } | null>(null), dropAside = () => { if (aside.current) dismissToast(aside.current.id); aside.current = null; };
  // another market, another wallet, or the page goes away: a close that is only asked for is told by its own page, and a press that is still out ends in its own toast (lib/engine/press-end)
  useEffect(() => () => {
    dropAside();
    const o = open.current; open.current = null; pressed.current = null; before.current = { busy: null, status: null }; if (!o) return;
    if (o.waits) { clearTimeout(o.waits); o.t.dismiss(); }
    else if (!o.over) { if (o.of) waitForEnd<SeatStatus>(o.of, o, (s) => { dropPress(o.of!); finish(o.t, s); }); else o.t.dismiss(); }
  }, [market, d.of]);
  useEffect(() => {
    if (status?.told) { before.current = { busy, status }; return; }
    const was = before.current; before.current = { busy, status };
    const title = (b: string | null) => (b === "buy" || b === "sell" ? order() || `${b === "buy" ? "Long" : "Short"} ${name}` : b ? `${WHAT[b] ?? "Working"} · ${name}` : `Your order · ${name}`);
    // a press that was not made: the toast that stands, and the note kept for a reload, belong to another one
    if (status?.aside) { before.current = was; if (status !== aside.current?.of) { dropAside(); aside.current = { id: say(title(status.aside), "failed", status.text), of: status }; } return; }
    if (busy && busy !== was.busy) dropAside();
    if (busy) pressed.current = busy;
    if (busy && busy !== was.busy) { const back = d.of ? takeBack<Open>(d.of) : undefined; open.current = back ?? { t: orderToast(title(busy)), busy, of: d.of }; if (!back) { if (d.of) keepPress(d.of, title(busy)); open.current.t.sign(PREPARING); /* "sent" only once the desk says so */ } }
    // the desk may say its last word twice, once when the button is free and once when the press is over
    if (status && (status !== was.status || busy !== was.busy) && (busy || !open.current || open.current.last !== `${status.tone} ${status.text}`)) {
      const o = (open.current ??= { t: orderToast(title(busy ?? pressed.current)), busy }); o.last = `${status.tone} ${status.text}`;
      // "filled" is the servers' word, "confirmed" the chain's: the person has the position with the first
      clearTimeout(o.waits); o.waits = undefined;
      if (status.tone !== "busy" && d.of) dropPress(d.of); // it has had its last word
      if (status.tone === "good" && status.was !== undefined) { o.t.sent(status.tx, status.text.replace(ASKED, ASKED_SHORT)); o.waits = setTimeout(() => o.t.dismiss(), WAITS); }
      else if (status.tone !== "busy") { o.over = true; finish(o.t, status); }
      else if (status.stage === "confirmed") o.t.done(`${status.text}${took(status)}`, { tx: status.tx });
      else if (status.stage === "filled") o.t.sent(status.tx, `${status.text}${took(status)}`);
      else if (status.stage) o.t.sent(status.tx, status.stage === "held" ? status.text : undefined);
      else o.t.sign(status.text);
    }
    // it ended without a word: the wallet's window was closed
    if (!busy && was.busy && !status) { open.current?.t.dismiss(); if (d.of) dropPress(d.of); }
    // the button is free before the last word is said, and a close that is only asked for ends a while later: all of it belongs to the toast of its press, until the next press or another market
    if (!busy && !status && !open.current?.waits) open.current = null;
  }, [busy, status]); // eslint-disable-line react-hooks/exhaustive-deps
}
