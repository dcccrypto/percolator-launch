"use client";

/**
 * The price the page shows for a market: from the pool where its token really trades (the stream when one is configured, else /api/live-price once a second),
 * held against what the price servers say. FOR LOOKING AT ONLY: tickets, limits, "Price now", profit and liquidation keep useLivePrice and the mark
 * (__tests__/live/money-isolation.test.ts fails the build if a money file imports lib/live).
 *
 * The page never drifts from the price orders use unseen: a pool price more than BAND_BPS from the servers' is not shown, one more than NOTE_BPS from it is shown
 * with the servers' beside it, and with no live price from the servers there is no pool price at all.
 */
import { useCallback, useState, useSyncExternalStore } from "react";
import { useLivePrice, type Live } from "@/hooks/lean/addons/useLivePrice";
import { sharedLiveClient, useLiveMark } from "@/hooks/useLiveMark";
import { POOL_RULE } from "@/lib/live/protocol";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenUsd, tokensPer, type Per } from "@/lib/engine/per-token";

export const BAND_BPS = 200n, NOTE_BPS = 30n, POLL_MS = 1_000;
/** a pool price older than this is not shown */
export const OLD_MS = 6_000;

interface Poll { listeners: Set<() => void>; usd: number | null; at: number; timer: ReturnType<typeof setTimeout> | null; busy: boolean; fails: number; /** drops the price when it is OLD_MS old, whether or not an answer comes */ old?: ReturnType<typeof setTimeout> }
const polls = new Map<string, Poll>();
let watching = false;
const hidden = () => typeof document !== "undefined" && document.hidden;

function set(p: Poll, usd: number | null) {
  clearTimeout(p.old);
  // a failed or a hanging read must not keep a price on the page past its age: it goes by the clock, not by the next answer
  if (usd !== null) p.old = setTimeout(() => set(p, null), Math.max(0, p.at + OLD_MS - Date.now()));
  if (p.usd === usd) return;
  p.usd = usd; p.listeners.forEach((f) => f());
}
async function ask(mint: string, p: Poll) {
  if (p.busy) return;
  if (p.timer) { clearTimeout(p.timer); p.timer = null; }
  if (hidden() || !p.listeners.size) return;
  p.busy = true;
  const from = Date.now();
  try {
    const r = await fetch(`/api/live-price?m=${mint}`, { signal: AbortSignal.timeout(4_000) });
    if (!r.ok) throw new Error(String(r.status));
    const j = (await r.json()) as { px?: unknown; ageMs?: unknown };
    // how old the answer is: the read, the time it was kept at the edge, and the way here
    const age = (typeof j.ageMs === "number" ? j.ageMs : 0) + Number(r.headers.get("age") ?? 0) * 1_000 + (Date.now() - from);
    p.fails = 0;
    if (typeof j.px === "number" && j.px > 0 && Number.isFinite(j.px) && age < OLD_MS) { p.at = Date.now() - age; set(p, j.px); } else set(p, null);
  } catch {
    p.fails++;
  } finally {
    p.busy = false;
    if (!p.timer && p.listeners.size && !hidden()) p.timer = setTimeout(() => { p.timer = null; void ask(mint, p); }, Math.min(10_000, Math.max(0, POLL_MS * 2 ** Math.min(p.fails, 4) - (Date.now() - from))));
  }
}
/** a tab that comes back shows nothing from before it left, and asks at once */
function seen() { if (!hidden()) for (const [mint, p] of polls) { if (p.usd !== null && Date.now() - p.at >= OLD_MS) set(p, null); void ask(mint, p); } }

/** dollars for one token from /api/live-price, asked once a second while somebody shows it and the tab is in front; null = none */
export function usePoolPrice(mint: string | null): number | null {
  const subscribe = useCallback((f: () => void) => {
    if (!mint) return () => {};
    let p = polls.get(mint);
    if (!p) polls.set(mint, (p = { listeners: new Set(), usd: null, at: 0, timer: null, busy: false, fails: 0 }));
    p.listeners.add(f);
    if (!watching && typeof document !== "undefined") { watching = true; document.addEventListener("visibilitychange", seen); }
    void ask(mint, p);
    return () => { p.listeners.delete(f); if (!p.listeners.size) { if (p.timer) clearTimeout(p.timer); clearTimeout(p.old); p.timer = null; polls.delete(mint); } };
  }, [mint]);
  return useSyncExternalStore(subscribe, () => (mint ? polls.get(mint)?.usd ?? null : null), () => null);
}

export interface PagePrice {
  /** what to draw, quote atoms per market unit (as useLivePrice's) */
  px: bigint;
  /** the price servers' state, unchanged: "stopped" still means that orders do not fill */
  state: Live["state"];
  from: "pool" | "servers" | "chain";
  /** the servers' price when it differs from the drawn one by more than NOTE_BPS: what an order starts from */
  fills: bigint | null;
}

/** the choice itself, alone so that it can be tested against a pool that somebody pushes */
export function choosePrice(servers: Live, poolUsd: number | null, per: Per): PagePrice {
  const as = (from: PagePrice["from"]): PagePrice => ({ px: servers.px, state: servers.state, from, fills: null });
  if (servers.state !== "live") return as("chain");
  if (per === null || poolUsd === null || !(poolUsd > 0) || servers.px <= 0n) return as("servers");
  const n = Math.round(poolUsd * Number(per) * 1e6);
  if (!Number.isSafeInteger(n) || n <= 0) return as("servers");
  const px = BigInt(n), off = px > servers.px ? px - servers.px : servers.px - px;
  if (off * 10_000n > servers.px * BAND_BPS) return as("servers");
  return { px, state: "live", from: "pool", fills: off * 10_000n > servers.px * NOTE_BPS ? servers.px : null };
}

export function usePagePrice(it: MarketItem): PagePrice {
  const servers = useLivePrice(it), per = tokensPer(it), mint = it.mint && servers.state === "live" ? it.mint : null;
  // one message per trade where a stream is configured (LIVE_PRICE_WS_URL)
  const stream = useLiveMark({ mint: it.mint, unitExp: it.unitExp }, tokenUsd(it.markPrice, per), { active: !!mint });
  // a server that does not say it follows the page's pool rule may price a token from a quiet or a different pool: its token prices are not shown
  const ruled = useSyncExternalStore(useCallback((f: () => void) => sharedLiveClient().onServer(f), []), () => sharedLiveClient().poolRule >= POOL_RULE, () => false);
  const streamed = ruled && per !== null && stream.live !== null ? stream.live / Number(per) : null;
  // the stream first, a read a second while it has nothing, the price servers' number when neither has one: the same 2 % and 0.3 % for all three (choosePrice)
  const polled = usePoolPrice(streamed === null ? mint : null);
  return choosePrice(servers, streamed ?? polled, per);
}

/** which way the drawn text last moved; null until it has */
export function useDirection(px: bigint, text: string): { dir: "up" | "down" | null; turn: number } {
  const [was, setWas] = useState<{ px: bigint; text: string; dir: "up" | "down" | null; turn: number }>({ px, text, dir: null, turn: 0 });
  if (was.text !== text) setWas({ px, text, dir: px > was.px ? "up" : px < was.px ? "down" : was.dir, turn: was.turn + 1 });
  return { dir: was.dir, turn: was.turn };
}
