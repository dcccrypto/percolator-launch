"use client";

/** One way to name a market on the portfolio, listed or not: name, picture and unit. Never an address. */
import { tokensPer, type Per } from "@/lib/engine/per-token";
import { askNames, drawn, known, unitIn, unitOf } from "@/lib/engine/addons/views/known-names";
import { NAMELESS, NAME_COMES, UNNAMED, type KnownName } from "@/lib/engine/addons/views/market-names";
import { asideOf, type MarketItem } from "@/lib/engine/addons/views/read";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useLeanApp } from "../../LeanAppProvider";
import { useOldNames } from "@/hooks/lean/addons/useMarketNames";

export interface NamedMarket { name: string; mint: string | null; official?: boolean; listed: boolean; /** tokens in one unit; null = not known */ per: Per; /** the list or the name is still being read: nothing is said about the market yet, no age and no number */ pending?: true }
export type Named = (market: string) => NamedMarket;
/** the place of a figure whose market is still being read */
export const COMES = "…";

/** those of `markets` whose name the list does not give, also one that it only keeps aside: what is aside mostly is so because its feed could not be read or is not listed */
const unlisted = (items: MarketItem[], markets: readonly string[]): string[] => { const by = new Set(items.map((it) => it.address.toBase58())); return markets.filter((k) => { const a = asideOf(items, k); return !by.has(k) && !a?.asset && !a?.official; }); };
const feedless = (items: MarketItem[]): string[] => items.flatMap((it) => (it.asset || it.official ? [] : [it.address.toBase58()]));

export function useNamed(ctx: AddonsContext | null, items: MarketItem[] | undefined, /** every market the page speaks of */ markets: readonly string[]): Named {
  const asked = items ? [...unlisted(items, markets), ...feedless(items)] : [], { loaded, retrying } = useLeanApp().addons, old = useOldNames(ctx, asked, !ctx && (!loaded || !!retrying));
  /** asked for and no answer yet, also when there is nobody to ask yet (a list kept from the last visit is drawn before the chain can be read); a market that this page did not ask for has none to wait for */
  const waits = (k: string): boolean => !items || (old(k) === undefined && asked.includes(k));
  return namesWith(items, old, waits);
}
/** the same, asked once and waited for: for a file, where no name can come later. Throws when a market is in it of which nothing is known yet */
export async function readNamed(ctx: AddonsContext | null, items: MarketItem[], markets: readonly string[]): Promise<Named> {
  const ask = [...unlisted(items, markets), ...feedless(items).filter((k) => markets.includes(k))]; if (ask.length && !ctx) throw new Error("the chain cannot be read yet");
  const all = () => ask.every((k) => known(k)?.n !== undefined);
  if (ask.length) await askNames(ctx!, ask).catch((e: unknown) => { if (!all()) throw e; }); if (!all()) throw new Error("a name cannot be read yet");
  return namesWith(items, (k) => known(k)?.n ?? null, () => false);
}
/** the one place where a page or a file names a market. How it counts, if nobody says it now, is what was known of it */
function namesWith(items: MarketItem[] | undefined, old: (k: string) => KnownName | null | undefined, waits: (k: string) => boolean): Named {
  const by = new Map((items ?? []).map((it) => [it.address.toBase58(), it]));
  return (k) => {
    const unit = () => tokensPer({ unitExp: unitOf(k) }), it = by.get(k) ?? asideOf(items, k), was = it && !it.asset && !it.official ? old(k) : undefined, called = was?.name === NAMELESS ? undefined : was, stands = it && drawn(it, items);
    // its feed could not be read or is not listed: the label is then only its address
    if (it && !it.asset && !it.official && /^Market /.test(it.label)) return { name: called?.name ?? (waits(k) ? NAME_COMES : UNNAMED), mint: called?.mint ?? it.mint ?? null, listed: true, per: unit() ?? (it.unitExp == null ? null : tokensPer(it)), ...(waits(k) ? { pending: true as const } : {}) };
    // its own unit goes with its own name: what the book says can be of a later answer, and of another token
    if (it) return { name: stands!, mint: it.mint ?? null, official: it.official, listed: true, per: tokensPer({ unitExp: unitIn(it) }) ?? tokensPer(it) };
    const n = old(k);
    if (waits(k)) return { name: n && n.name !== NAMELESS ? n.name : NAME_COMES, mint: n?.mint ?? null, listed: false, per: unit(), pending: true };
    return n ? { name: n.name, mint: n.mint, official: !n.mint && n.name !== NAMELESS, listed: false, per: tokensPer(n) } : { name: NAMELESS, mint: null, listed: false, per: unit() };
  };
}
