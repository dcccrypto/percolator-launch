"use client";

/** Which market the trade page is on and what is known of it: the address, the first market that trades, the side chosen, the seat, and the reads that are still on their way. Moved out of LeanTrade.tsx line by line. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, usePathname } from "next/navigation";
import useSWR from "swr";
import { parseMarket } from "@percolator/lean";
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { livePxText, tokensPer, type Per } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { useLivePrices, type Live } from "@/hooks/lean/addons/useLivePrice";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { opensOn, tradesNow } from "@/lib/engine/market-heads";
import { saidEarly } from "@/lib/engine/early-paint";
import { useCarry, useTypedOwner } from "@/hooks/lean/useTypedAmount";
import { heldIn, holdsHere, setHeld } from "../../shell/held";
import { usePrivyBridge } from "@/hooks/usePrivyBridge";
import { useSide } from "./side";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { isCreator, useOrderedMarkets, usePositions, walletUnread } from "../shared";
import { shortKey } from "../ui";
import { useNamed } from "../pages/portfolio/names";
import { marketInPath } from "../terminal/open-market";

/** a market that is not in the list yet (launched a moment ago) is looked for this often and this many times, then with the list's own slow poll */
export const LOOK_EVERY_MS = 3_000;
export const LOOK_TRIES = 10;
/** true while a market named in the address is missing from the list and still being looked for */
function useLookFor(address: string | null, refresh: () => Promise<void>): boolean {
  const read = useRef(refresh);
  read.current = refresh;
  const [given, setGiven] = useState<string | null>(null);
  useEffect(() => {
    if (!address) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined, tries = 0;
    const next = () => { timer = setTimeout(() => void look(), LOOK_EVERY_MS); };
    const look = async () => {
      if (document.visibilityState !== "hidden") { tries++; await read.current().catch(() => {}); }
      if (!alive) return;
      if (tries >= LOOK_TRIES) setGiven(address); else next();
    };
    next();
    return () => { alive = false; clearTimeout(timer); };
  }, [address]);
  return !!address && given !== address;
}

/** what stands at an address that no list has: a market of this exchange that is not in the list yet, or nothing of ours (one of another exchange is none here: no page of this app reads it). undefined = not read yet, null = it could not be read */
export type There = "nothing" | "new";
export async function readThere(ctx: AddonsContext, address: string): Promise<There> {
  const a = await ctx.conn.getAccountInfo(new PublicKey(address), "confirmed"), { programs, dex } = ctx.lean.deployment;
  if (!a || !a.owner.equals(programs.percolator)) return "nothing";
  try { return parseMarket(Buffer.from(a.data)).dex.equals(dex) ? "new" : "nothing"; } catch { return "nothing"; }
}
function useAt(ctx: AddonsContext | null, address: string | null): There | null | undefined {
  const r = useSWR(ctx && address ? ["market-at", address] : null, () => readThere(ctx!, address!), { revalidateOnFocus: false });
  return r.data ?? (!ctx || r.error ? null : undefined);
}

/** an adapter that is not there this long after the page started is not coming soon */
const UNANSWERED_MS = 2_000;
const useAfter = (on: boolean, ms: number): boolean => {
  const [due, setDue] = useState(false);
  useEffect(() => { if (!on) { setDue(false); return; } const t = setTimeout(() => setDue(true), ms); return () => clearTimeout(t); }, [on, ms]);
  return on && due;
};

/** the tab says the price of the header. One that stopped is none: a tab in the background has no room to say how old it is. While the servers are still answering the title waits as it is */
export const tabTitle = (name: string, now: Live, per: Per): string | null => (now.state === "wait" ? null : `${name}${now.state === "stopped" ? "" : ` ${livePxText(now.px, per)}`} | Percolator`);
const NONE: readonly string[] = [];
/** the market an amount was typed for, to open there again: not one that is over or on no list, where nothing can be opened. The dollars go through it to the next market (useCarry) and would keep the page there */
export const typedAt = (of: string | null, at: (a: string) => (Pick<MarketItem, "unlisted"> & Parameters<typeof marketGroup>[0]) | null | undefined): string | null => { const it = of ? at(of) : null; return it && (it.unlisted || marketGroup(it) === "ended") ? null : of; };

export function useTradePage(marketProp?: string) {
  // the address first: another market is another address on the same page (terminal/open-market.ts), which the page's own parameters do not follow
  const params = useParams<{ slab?: string }>(), path = usePathname();
  const market = marketInPath(path) ?? marketProp ?? (params?.slab ? marketInPath(`/trade/${params.slab}`) : undefined);
  const app = useLeanApp();
  const m = useOrderedMarkets(true);
  const w = useWalletCompat();
  const valid = useMemo(() => { try { return market ? new PublicKey(market).toBase58() : null; } catch { return undefined; } }, [market]);
  // /trade without an address opens on the first market that trades now and STAYS there: the list changes its order with every trade, and a price can go quiet, but the
  // person has typed a size for the market they see
  const typed = useTypedOwner("seat-first", "order"), typedFor = typedAt(typed, m.at);
  const [opened, setOpened] = useState<string | null>(null);
  const want = valid ?? opened ?? typedFor; // typedFor: an amount or a size was typed, the page was left and opened again
  const unanswered = useAfter(!app.adapter, UNANSWERED_MS);
  const it = useMemo(() => {
    if (!m.items) return undefined;
    if (want) return m.at(want) ?? (m.isEarly ? undefined : null); // a market of one's own that is not open yet is not in the page's file
    // without an address: a market that was really read before one that is only saved
    const said = saidEarly(), read = m.isEarly ? m.ordered.filter(m.fromLive) : [], pool = read.length ? read : m.ordered;
    return pool.find((x) => x.address.toBase58() === said && tradesNow(x)) ?? opensOn(pool) ?? (m.isEarly ? undefined : null);
  }, [m.items, m.ordered, m.isEarly, want]); // eslint-disable-line react-hooks/exhaustive-deps
  // on no list and not read either: the account itself says at once whether there is a market at all
  const there = useAt(app.addons.ctx, want && it === null ? want : null);
  // a saved copy in place of the live market, because a read was refused or not answered or the list is old: the market is shown, with no ticket (nothing is sized or signed from
  // it). A market the live list has keeps its ticket whatever else was refused. "not answered": the RPC client tries a refused read again for half a minute before there is an error
  const lookOnly = !!m.isEarly && !(!!it && m.fromLive(it)) && (!!app.error || !!m.failing || unanswered || (m.earlyAt !== undefined && Date.now() - m.earlyAt >= MAX_TOTAL_AGE_MS));
  const seen = it ? it.address.toBase58() : null, settled = !!it && tradesNow(it);
  useEffect(() => { if (!valid && !opened && seen && (settled || typedFor === seen)) setOpened(seen); }, [valid, opened, seen, settled, typedFor]);
  // the bar of positions, which keeps the mark on the other pages, is not on this one
  const some = heldIn(m.isEarly ? null : m.items, !!w.publicKey, walletUnread(m.items, w.publicKey?.toBase58())); useEffect(() => { if (some !== null) setHeld(some); }, [some]);
  // from one market to another on this page (a row, the search, Back)
  useCarry(seen, holdsHere(it, w, usePrivyBridge().authenticated));
  // without an address the first picture names the first market of the list, and the page may open on the one typed in before: a press on that picture was not for this market
  const [side, setSide] = useSide(seen, valid || !typedFor ? path : null), buys = side === "long", setBuys = (b: boolean) => { setSide(b ? "long" : "short"); if (!valid && seen) setOpened(seen); }; // a side is chosen for the market on screen
  const acct = useLeanAccount(), seat = useSeat(app.addons.ctx, lookOnly ? null : it ?? null, () => Promise.all([m.refresh(), acct.refresh()]));
  const row = usePositions().rows?.find((r) => r.key === it?.address.toBase58()), entry = row?.entry ?? null;
  // a market made a moment ago is in the list before its pool is (just-launched.ts): it is looked for until the pool is there too
  const looking = useLookFor(want && (it === null || it?.trading?.stage === "no-risk") ? want : null, m.refresh);
  // the picker lists the markets you can open on now (a live price), the ones you hold a position in or created, and the one on screen; not the 70+ others still setting up
  const mine = m.ordered.filter((x) => (marketGroup(x) === "live" && !isMarketStale(x)) || !!x.position || (marketGroup(x) !== "ended" && isCreator(x, w.publicKey ?? null)) || x.address.toBase58() === (it?.address.toBase58() ?? want)), live = it && !mine.some((x) => x.address.equals(it.address)) ? [...mine, it] : mine;
  // a market off the list has its token's name and picture here too, as on /markets, never its address. `drawn` is for pictures and names only: an order is made from the market as it was read
  const named = useNamed(app.addons.ctx, m.items, NONE), plain = (x: MarketItem) => !!x.asset || !!x.official;
  const nameOf = (x: MarketItem) => (plain(x) ? m.nameOf(x) : named(x.address.toBase58()).name);
  const drawn = (x: MarketItem): MarketItem => { const mint = plain(x) || x.mint ? null : named(x.address.toBase58()).mint; return mint ? { ...x, mint } : x; };
  const name = it ? nameOf(it) : want ? shortKey(want) : "Trade";
  const liveOf = useLivePrices(it ? [it] : []), now = it ? liveOf(it) : undefined, title = it && now ? tabTitle(name, now, tokensPer(it)) : null;
  useEffect(() => { if (title) document.title = title; }, [title]);
  return { app, m, w, valid, want, unanswered, it, there, lookOnly, buys, setBuys, seat, row, entry, looking, live, name, nameOf, drawn, now };
}
