"use client";
/** The order box tells the ruler what it shows (shown.ts): from the figures of order.ts and the desk, and told again only when one of them has changed. */
import { useEffect, useRef } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { seatEntry } from "@/lib/engine/addons/seat/entry";
import { tokenUsd } from "@/lib/engine/per-token";
import { boxPrice, liqWords, worthAt, type Behind } from "./figures";
import type { SeatOrder } from "./order";
import { showOrder, type ShownOrder } from "./shown";

type Said = Pick<SeatOrder, "per" | "sending" | "q" | "added" | "held" | "after" | "all" | "liq" | "cost" | "gate" | "x" | "range" | "chosen" | "preview" | "setLever" | "box" | "adds" | "goes" | "moneyBox" | "view" | "comes" | "pos" | "short">;
/** `it`: the market of the press while one is out (order.ts), so nothing moves on the ruler meanwhile */
export function shownOrder(it: Pick<MarketItem, "address" | "markPrice">, buys: boolean, o: Said): { key: string; order: ShownOrder } {
  const { per, held } = o, market = it.address.toBase58(), now = it.markPrice, num = (px: bigint) => tokenUsd(px, per), flag = (px: bigint) => ({ price: num(px), text: boxPrice(px, per) });
  const liqOf = (v: bigint | "none" | null): ShownOrder["liq"] => (v === null || v === "none" ? v : { price: num(v), text: liqWords(v, now, per) });
  // a price on the ruler, per token, in the market's own units
  const units = (p: number): bigint => (per === null || !(p > 0) ? 0n : BigInt(Math.round(p * Number(per) * 1e6)));
  const lever = o.adds && o.range && o.range.max > 1 && !o.box.locked && !o.sending ? { value: Math.min(o.x, o.range.max), max: o.range.max, set: o.setLever, liqAt: (x: number) => { const l = o.chosen !== null && o.chosen > 0n ? o.preview(o.chosen, x)?.liq ?? null : null; return l === null || l === "none" ? null : num(l); } } : null;
  // too much typed: as for the most that fits, which is what one press sets
  const less = o.moneyBox.less !== null ? o.preview(o.moneyBox.less, 1) : null, sum = o.all ?? o.after, opens = less ? { q: less.q, px: less.px, left: less.left, liq: less.liq } : /* only what a press would send: more than there is in the wallet makes no order, nor does what the button refuses */ o.goes && !o.short && o.q && o.added > 0n && o.cost && sum && !o.gate.block ? { q: o.added, px: o.cost.px, left: sum.left, liq: o.liq } : null;
  if (opens) {
    const signed = (o.adds ? held : 0n) + (buys ? opens.q : -opens.q), b: Behind = { held: signed, left: opens.left, mark: now, liq: opens.liq };
    return { key: ["o", market, buys, o.sending, opens.q, opens.px, opens.left, opens.liq, now, held, lever?.value, lever?.max].join(), order: { market, side: buys ? "long" : "short", stage: o.sending ? "sending" : "typed", entry: flag(opens.px), liq: liqOf(opens.liq), haveAt: b.liq === null ? null : (p) => worthAt(b, units(p)), lever } };
  }
  if (held !== 0n && o.view && o.pos) {
    const entry = seatEntry(o.view), h = o.pos.health, liq = !h || h.status === "unknown" /* a market that is closing: not "never" */ ? null : h.liqPrice === null ? "none" as const : h.liqPrice, size = held < 0n ? -held : held, seen = new Map<bigint, bigint | null>(), comes = o.comes;
    // the program's own trade says what a close at that price pays, a gain that comes a little later in it (useSeat `comes`)
    const at = (px: bigint) => { if (!seen.has(px)) { const past = liq !== null && liq !== "none" && (held > 0n ? px <= liq : px >= liq), c = past || px <= 0n ? null : comes?.(size, px) ?? null; seen.set(px, c ? c.out + c.owed : null); } return seen.get(px)!; };
    return { key: ["h", market, held, entry, liq, now, o.view.account.equity, o.view.seat.seq, o.sending, !!comes].join(), order: { market, side: held > 0n ? "long" : "short", stage: "held", entry: entry === null ? null : flag(entry), liq: liqOf(liq), haveAt: comes ? (p) => at(units(p)) : null, lever: null } };
  }
  return { key: ["n", market, buys, lever?.value, lever?.max].join(), order: { market, side: buys ? "long" : "short", stage: "none", entry: null, liq: null, haveAt: null, lever } };
}
export function useTellRuler(it: MarketItem, buys: boolean, o: SeatOrder): void {
  const s = shownOrder(it, buys, o), last = useRef<{ key: string; order: ShownOrder } | null>(null);
  if (last.current?.key !== s.key) last.current = s;
  const told = last.current.order;
  useEffect(() => { showOrder(told); }, [told]);
  useEffect(() => () => showOrder(null), []);
}
