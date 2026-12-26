"use client";

/** One way to name a market on the portfolio, listed or not: name, picture and unit. Never an address. */
import { tokensPer, type Per } from "@/lib/engine/per-token";
import { NAMELESS, UNNAMED } from "@/lib/engine/addons/views/market-names";
import { asideOf, marketName, type MarketItem } from "@/lib/engine/addons/views/read";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useOldNames } from "@/hooks/lean/addons/useMarketNames";

export interface NamedMarket { name: string; mint: string | null; official?: boolean; listed: boolean; /** tokens in one unit; null = not known */ per: Per }
export type Named = (market: string) => NamedMarket;

export function useNamed(ctx: AddonsContext | null, items: MarketItem[] | undefined, /** every market the page speaks of */ markets: readonly string[]): Named {
  const by = new Map((items ?? []).map((it) => [it.address.toBase58(), it])), old = useOldNames(ctx, items ? [...markets.filter((k) => !by.has(k) && !asideOf(items, k)), ...(items ?? []).flatMap((it) => (it.asset || it.official ? [] : [it.address.toBase58()]))] : []);
  return (k) => {
    const it = by.get(k) ?? asideOf(items, k), was = it && !it.asset && !it.official ? old(k) : undefined, known = was?.name === NAMELESS ? undefined : was;
    // its feed could not be read or is not listed: the label is then only its address
    if (it && !it.asset && !it.official && /^Market /.test(it.label)) return { name: known?.name ?? UNNAMED, mint: known?.mint ?? it.mint ?? null, listed: true, per: it.unitExp != null ? tokensPer(it) : was ? tokensPer(was) : null };
    if (it) return { name: marketName(it, items), mint: it.mint ?? null, official: it.official, listed: true, per: tokensPer(it) };
    const n = items ? old(k) : undefined;
    return n ? { name: n.name, mint: n.mint, official: !n.mint && n.name !== NAMELESS, listed: false, per: tokensPer(n) } : { name: n === undefined ? "…" : NAMELESS, mint: null, listed: false, per: null };
  };
}
