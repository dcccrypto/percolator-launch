"use client";
/** The price of the market beside its name, the largest figure on the page, and under or beside it how the day went or how old the price is. The ruler has the same number on its tag. */
import { memo, useEffect, useRef, useState, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { useIndexStats } from "@/hooks/lean/useIndexStats";
import { usePriceAge } from "@/hooks/lean/addons/useLivePrice";
import { useStoppedFor } from "@/hooks/lean/addons/useStoppedFor";
import { useDirection, usePagePrice } from "@/lib/live/page-price";
import { pricePlain, priceText } from "../../kit";
import { dayChange, plateLine } from "./ruler-figures";

const FLASH_MS = 300;
/** it ticks, and says when it is not the price now */
const Price: FC<{ it: MarketItem }> = memo(function Price({ it }) {
  const p = usePagePrice(it), v = tokenUsd(p.px, tokensPer(it)), text = priceText(v), { dir, turn } = useDirection(p.px, text), [faded, setFaded] = useState(0), on = p.state === "live";
  useEffect(() => { if (!turn) return; const h = setTimeout(() => setFaded(turn), FLASH_MS); return () => clearTimeout(h); }, [turn]);
  const tick = on && turn > faded ? dir : null;
  return <span data-testid="lean-mark" data-live={p.state} data-from={p.from} data-tick={tick ?? "none"} title={`${on ? "The price now, from the price servers: orders fill from it" : "Mark price: what positions are valued at"}. ${pricePlain(v)}`}
    className={`transition-colors duration-300 ${tick === "up" ? "text-long" : tick === "down" ? "text-short" : p.state === "stopped" ? "text-soft" : "text-ink"}`}>{text}{on ? <span data-testid="lean-live" className="sr-only"> live</span> : null}</span>;
});
/** how the day went against this price, or how old it is */
const Under: FC<{ it: MarketItem }> = ({ it }) => {
  const p = usePagePrice(it), per = tokensPer(it), { forMarket } = useIndexStats(), s = forMarket(it), age = usePriceAge(it), since = useStoppedFor(p.state === "stopped");
  // between the first server's answer and the second one's a price counts as stopped too: one that was never live says so only after a second
  const lived = useRef(""), id = it.address.toBase58(); if (p.state === "live") lived.current = id;
  const stopped = p.state === "stopped" && (lived.current === id || since >= 1), shown = tokenUsd(p.px, per), day = s?.asIs ? s.change24h : dayChange(s?.change24h, shown, tokenUsd(it.markPrice, per));
  const line = plateLine({ state: p.state === "stopped" && !stopped ? "wait" : p.state, stoppedFor: since, known: p.px > 0n && per !== null, answered: age.answered, same: age.same, change: day });
  return stopped ? <span data-testid="lean-live-stopped" role="status" title="This is the price on chain" className="text-warn">{line.text}<span className="sr-only">. This is the price on chain.</span></span>
    : <span data-testid="lean-change" title={s?.note ?? "The price shown against the one 24 h ago"} className={line.old ? "text-warn" : / 24h$/.test(line.text) && day !== null ? (day > 0 ? "text-long" : day < 0 ? "text-short" : "text-soft") : "text-soft"}>{line.text}</span>;
};
export const HeadPrice: FC<{ it: MarketItem; phone?: boolean }> = ({ it, phone }) => (
  <span className={`fig flex shrink-0 whitespace-nowrap ${phone ? "flex-col items-end" : "items-baseline gap-2"}`}><span className="text-market font-semibold tracking-[-0.015em]">{/* another market's price is no rise and no fall */}<Price key={it.address.toBase58()} it={it} /></span><span className="text-label font-normal"><Under it={it} /></span></span>
);
