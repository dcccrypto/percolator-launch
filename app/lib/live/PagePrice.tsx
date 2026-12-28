"use client";

/**
 * The headline price of a market: it ticks (green up, red down), its digits keep their places, and the line under it has one height whatever it says.
 * A small leaf, so a tick redraws this and nothing else. It draws text and takes no part in an order.
 */
import { memo, useEffect, useRef, useState, type FC } from "react";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { livePxText, tokensPer } from "@/lib/engine/per-token";
import { useStoppedFor } from "@/hooks/lean/addons/useStoppedFor";
import { useDirection, usePagePrice } from "./page-price";

export const FLASH_MS = 700;

export const PagePrice: FC<{ it: MarketItem; className?: string; align?: "left" | "right" }> = memo(function PagePrice({ it, className = "text-price", align }) {
  const p = usePagePrice(it), per = tokensPer(it), text = livePxText(p.px, per);
  const { dir, turn } = useDirection(p.px, text), since = useStoppedFor(p.state === "stopped"), on = p.state === "live";
  const [faded, setFaded] = useState(0);
  useEffect(() => { if (!turn) return; const h = setTimeout(() => setFaded(turn), FLASH_MS); return () => clearTimeout(h); }, [turn]);
  const fresh = on && turn > faded ? dir : null;
  // "stopped" is also what a price counts as between the first server's answer and the second one's. A market whose price was never live says so only after a second:
  // the words came and went while connecting, and on a phone the page moved down and up with them
  const lived = useRef(""), id = it.address.toBase58();
  if (on) lived.current = id;
  const stopped = p.state === "stopped" && (lived.current === id || since >= 1);
  return (
    <span className={`flex shrink-0 flex-col ${align === "right" ? "items-end" : ""}`}>
      <span data-testid="lean-mark" data-live={p.state} data-from={p.from} data-tick={fresh ?? "none"}
        title={on ? "The price now, from the price servers: orders fill from it" : "Mark price: what positions are valued at"}
        className={`fig font-semibold transition-colors duration-300 ${className}`} style={{ color: fresh === "up" ? "var(--long)" : fresh === "down" ? "var(--short)" : "var(--text)" }}>{text}</span>
      {/* a line stands under it only where the number is not the price now */}
      {on ? <span data-testid="lean-live" className="sr-only">live</span> : stopped ? <span data-testid="lean-live-stopped" role="status" title="This is the price on chain" className="whitespace-nowrap text-[11px] leading-[14px] text-warn">Live price stopped{since >= 5 ? ` ${since}s ago` : ""}<span className="sr-only">. This is the price on chain.</span></span> : null}
    </span>
  );
});
