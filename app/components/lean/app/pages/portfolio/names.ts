"use client";

/** One way to name a market on the portfolio, listed or not: name, picture and unit. Never an address. */
import { tokensPer, type Per } from "@/lib/engine/per-token";
import { NAMELESS, NAME_COMES, UNNAMED } from "@/lib/engine/addons/views/market-names";
import { asideOf, marketName, type MarketItem } from "@/lib/engine/addons/views/read";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useOldNames } from "@/hooks/lean/addons/useMarketNames";

export interface NamedMarket { name: string; mint: string | null; official?: boolean; listed: boolean; /** tokens in one unit; null = not known */ per: Per; /** the list or the name is still being read: nothing is said about the market yet, no age and no number */ pending?: true }
export type Named = (market: string) => NamedMarket;
/** the place of a figure whose market is still being read */
export const COMES = "…";

export function useNamed(ctx: AddonsContext | null, items: MarketItem[] | undefined, /** every market the page speaks of */ markets: readonly string[]): Named {
  const by = new Map((items ?? []).map((it) => [it.address.toBase58(), it]));
  const asked = items ? [...markets.filter((k) => !by.has(k) && !asideOf(items, k)), ...items.flatMap((it) => (it.asset || it.official ? [] : [it.address.toBase58()]))] : [], old = useOldNames(ctx, asked);
  /** asked for and no answer yet; a market that this page did not ask for has none to wait for */
  const waits = (k: string): boolean => !items || (old(k) === undefined && asked.includes(k));
  return (k) => {
    const it = by.get(k) ?? asideOf(items, k), was = it && !it.asset && !it.official ? old(k) : undefined, known = was?.name === NAMELESS ? undefined : was;
    // its feed could not be read or is not listed: the label is then only its address
    if (it && !it.asset && !it.official && /^Market /.test(it.label)) return { name: known?.name ?? (waits(k) ? NAME_COMES : UNNAMED), mint: known?.mint ?? it.mint ?? null, listed: true, per: it.unitExp != null ? tokensPer(it) : was ? tokensPer(was) : null, ...(waits(k) ? { pending: true as const } : {}) };
    if (it) return { name: marketName(it, items), mint: it.mint ?? null, official: it.official, listed: true, per: tokensPer(it) };
    if (waits(k)) return { name: NAME_COMES, mint: null, listed: false, per: null, pending: true };
    const n = old(k);
    return n ? { name: n.name, mint: n.mint, official: !n.mint && n.name !== NAMELESS, listed: false, per: tokensPer(n) } : { name: NAMELESS, mint: null, listed: false, per: null };
  };
}
