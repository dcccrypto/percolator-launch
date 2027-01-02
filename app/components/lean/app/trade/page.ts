"use client";

/** Which market the trade page is on and what is known of it: the address, the first market that trades, the side chosen, the seat, and the reads that are still on their way. Moved out of LeanTrade.tsx line by line. */
import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, usePathname } from "next/navigation";
import useSWR from "swr";
import { STATUS, parseMarket } from "@percolator/lean";
import { PublicKey } from "@solana/web3.js";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { useWalletCompat } from "@/hooks/useWalletCompat";
import { tokenPxText, tokensPer } from "@/lib/engine/per-token";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { closingOf } from "@/lib/engine/addons/views/lock";
import { useLivePrices } from "@/hooks/lean/addons/useLivePrice";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { isMarketStale } from "@/lib/engine/addons/views/market-stale";
import { MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { opensOn, tradesNow } from "@/lib/engine/market-heads";
import { saidEarly } from "@/lib/engine/early-paint";
import { lookOnly as toLookAt } from "@/lib/engine/first-look";
import { useSide } from "./side";
import { useTypedOwner } from "@/hooks/lean/useTypedAmount";
import { useLeanAccount, useLeanApp } from "../LeanAppProvider";
import { isCreator, useOrderedMarkets, usePositions } from "../shared";
import { shortKey } from "../ui";
import { useNamed } from "../pages/portfolio/names";
import { NAMELESS, UNNAMED } from "@/lib/engine/addons/views/market-names";
import { marketInPath } from "../terminal/open-market";
import { openingItem } from "@/lib/engine/addons/launcher/just-launched";
import { OPENING_LATE_MS } from "./OpeningTicket";

/** a market that is not in the list yet (launched a moment ago) is looked for this often and this many times, then with the list's own slow poll */
export const LOOK_EVERY_MS = 3_000;
export const LOOK_TRIES = 10;
/** true while a market named in the address is missing from the list and still being looked for */
function useLookFor(address: string | null, refresh: () => Promise<void> | void): boolean {
  const read = useRef(refresh);
  read.current = refresh;
  const [given, setGiven] = useState<string | null>(null);
  useEffect(() => {
    if (!address) return;
    let alive = true, timer: ReturnType<typeof setTimeout> | undefined, tries = 0;
    const next = () => { timer = setTimeout(() => void look(), LOOK_EVERY_MS); };
    const look = async () => {
      if (document.visibilityState !== "hidden") { tries++; await Promise.resolve(read.current()).catch(() => {}); }
      if (!alive) return;
      if (tries >= LOOK_TRIES) setGiven(address); else next();
    };
    next();
    return () => { alive = false; clearTimeout(timer); };
  }, [address]);
  return !!address && given !== address;
}

/** what stands at an address that no list has: a market of this exchange that is not in the list yet, one that has ended ("over"), or nothing of ours (one of another exchange is none here: no page of this app reads it). undefined = not read yet, "unread" = it could not be read (asked again), null = this page has nothing to read it with */
export type There = "nothing" | "new" | "over";
export async function readThere(ctx: AddonsContext, address: string): Promise<There> {
  const a = await ctx.conn.getAccountInfo(new PublicKey(address), "confirmed"), { programs, dex } = ctx.lean.deployment;
  if (!a || !a.owner.equals(programs.percolator)) return "nothing";
  try { const m = parseMarket(Buffer.from(a.data)); return !m.dex.equals(dex) ? "nothing" : m.status > STATUS.ACTIVE ? "over" : "new"; } catch { return "nothing"; }
}
function useAt(ctx: AddonsContext | null, address: string | null): There | "unread" | null | undefined {
  const r = useSWR(ctx && address ? ["market-at", address] : null, () => readThere(ctx!, address!), { revalidateOnFocus: false });
  return r.data ?? (!ctx ? null : r.error ? "unread" : undefined);
}

/** a page that stands stays this long while its market is read anew (a wallet has just connected, or the first list has got too old before the live one is here): an open order sheet and what was typed stay. After that the market is shown to look at only */
export const HOLD_MS = 20_000;
/** a page that opens with a list younger than this, but too old to trade from, stands the same way from the start: the order sheet can be opened and filled in while the live list is read */
export const STANDS_FROM_MS = 120_000;

/** only a market that can be traded is held: for one that is still opening, is paused or has come to its end the page says so itself, and nothing of it is typed */
const stands = (x: MarketItem): boolean => !x.opening && !x.halted && tradesNow(x) && !closingOf(x)?.ended;

/** an adapter that is not there this long after the page started is not coming soon */
const UNANSWERED_MS = 2_000;
const useAfter = (on: boolean, ms: number): boolean => {
  const [due, setDue] = useState(false);
  useEffect(() => { if (!on) { setDue(false); return; } const t = setTimeout(() => setDue(true), ms); return () => clearTimeout(t); }, [on, ms]);
  return on && due;
};

const NONE: readonly string[] = [];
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
  const typedFor = useTypedOwner("seat-first", "order");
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
  const broken = !!app.error || !!m.failing || unanswered, lookOnly = !!m.isEarly && !(!!it && m.fromLive(it)) && (broken || (m.earlyAt !== undefined && Date.now() - m.earlyAt >= MAX_TOTAL_AGE_MS));
  // the market this page stands with, in place of none at all or of one to look at only. It says nothing about the wallet, and the desk below gets no market meanwhile: nothing can be ordered from it
  const stood = useRef<{ it: MarketItem; at: number } | null>(null), gap = it === undefined || (lookOnly && !!it); if (!gap) stood.current = it && stands(it) ? { it, at: Date.now() } : null;
  // where reads fail or nothing answers, nothing is held: the page says so at once, as it always did. A page that starts with an old list stands only once the chain's code is here: before, it could still turn out to be late
  const young = !!app.adapter && !!it && stands(it) && m.earlyAt !== undefined && Date.now() - m.earlyAt < STANDS_FROM_MS, was = stood.current?.it.address.toBase58();
  // counted from the moment the live market was gone, also over a read that failed in between: a page is never held twice for one gap
  const same = gap && !broken && (!it || stands(it)) && (young || (!!was && (want ?? was) === was)), tooLong = useAfter(gap, HOLD_MS);
  const hold = useMemo(() => (same && !tooLong ? toLookAt([it ?? stood.current!.it])[0]! : null), [same, tooLong, it]);
  const heldAt = hold ? hold.readAt ?? (it ? m.earlyAt : undefined) ?? stood.current?.at : undefined; // how old what stands here is
  const seen = it ? it.address.toBase58() : hold ? hold.address.toBase58() : null, settled = !!it && tradesNow(it);
  useEffect(() => { if (!valid && !opened && seen && (settled || typedFor === seen)) setOpened(seen); }, [valid, opened, seen, settled, typedFor]);
  const [side, setSide] = useSide(seen, valid || !typedFor ? path : null), buys = side === "long", setBuys = (b: boolean) => { setSide(b ? "long" : "short"); if (!valid && seen) setOpened(seen); }; // a side is chosen for the market on screen
  const acct = useLeanAccount(), seat = useSeat(app.addons.ctx, lookOnly || hold ? null : it ?? null, () => Promise.all([m.refresh(), acct.refresh()]));
  const row = usePositions().rows?.find((r) => r.key === it?.address.toBase58()), entry = row?.entry ?? null;
  // a market made a moment ago is in the list before its pool is (just-launched.ts): it is looked for until the pool is there too
  const looking = useLookFor(want && (it === null || it?.trading?.stage === "no-risk") ? want : null, m.look ?? m.refresh);
  // the picker lists the markets you can open on now (a live price), the ones you hold a position in or created, and the one on screen; not the 70+ others still setting up
  const mine = m.ordered.filter((x) => (marketGroup(x) === "live" && !isMarketStale(x)) || !!x.position || (marketGroup(x) !== "ended" && isCreator(x, w.publicKey ?? null)) || x.address.toBase58() === (it?.address.toBase58() ?? want)), live = it && !mine.some((x) => x.address.equals(it.address)) ? [...mine, it] : mine;
  // a market off the list has its token's name and picture here too, as on /markets, never its address. `drawn` is for pictures and names only: an order is made from the market as it was read
  const named = useNamed(app.addons.ctx, m.items, it ? [it.address.toBase58()] : want ? [want] : NONE), plain = (x: MarketItem) => !!x.asset || !!x.official;
  const nameOf = (x: MarketItem) => (plain(x) ? m.nameOf(x) : named(x.address.toBase58()).name);
  const drawn = (x: MarketItem): MarketItem => { const mint = plain(x) || x.mint ? null : named(x.address.toBase58()).mint; return mint ? { ...x, mint } : x; };
  // a market whose vault and limits have not reached this page: one this page launched (just-launched.ts), or one that the chain has at this address and the list does not have yet. With what is known of it, the real page is drawn
  const own = !!it?.opening, unlisted = it === null && !!want && (there === "new" || there === "over" || (there === null && looking)), known = unlisted ? named(want!) : null, token = known?.name === NAMELESS || known?.name === UNNAMED ? null : known;
  const opening = useMemo(() => (own ? it! : unlisted ? openingItem(new PublicKey(want!), { label: token?.name ?? shortKey(want!), asset: token?.name ?? null, ...(token?.mint ? { mint: token.mint, unitExp: token.per === 1n ? -6 : token.per === 1_000n ? -9 : token.per === 1_000_000n ? -12 : null } : {}) }) : null), [own, it, unlisted, want, token?.name, token?.mint, token?.per]); // eslint-disable-line react-hooks/exhaustive-deps
  const late = useAfter(!!opening, OPENING_LATE_MS);
  const name = it ? nameOf(it) : hold ? nameOf(hold) : opening ? opening.label : want ? shortKey(want) : "Trade";
  const liveOf = useLivePrices(it ? [it] : []), now = it ? liveOf(it) : undefined, title = it && now ? `${name} ${tokenPxText(now.px, tokensPer(it))} | Percolator` : null;
  useEffect(() => { if (title) document.title = title; }, [title]);
  return { app, m, w, valid, want, unanswered, it, opening, own, late, there, lookOnly, hold, heldAt, buys, setBuys, seat, row, entry, looking, live, name, nameOf, drawn, now };
}
