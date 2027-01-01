"use client";

/**
 * The wallet's seats that somebody else closed, for the portfolio and the header's notices: the order box's own read (seat/entry.ts closedUnder) and words (seat/words.ts underText), of the seats
 * the market list has read already. That read walks a seat's transactions, so it is made once for each state of a seat while the page is open, never on a poll.
 */
import { useCallback, useState } from "react";
import useSWR from "swr";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { closeLineOf, type MarketItem } from "@/lib/engine/addons/views/read";
import { closedUnder, heldOf, wasCut, type Closed } from "@/lib/engine/addons/seat/entry";
import { ordered } from "@/lib/engine/addons/seat/deposit-note";
import { underText } from "@/lib/engine/addons/seat/words";
import { closingOf } from "@/lib/engine/addons/views/lock";
import type { Per } from "@/lib/engine/per-token";

export interface ClosedHere { it: MarketItem; under: Closed }
const looked = new Map<string, Promise<Closed | null>>();
const NONE: ClosedHere[] = [];

export function useClosedUnder(ctx: AddonsContext | null, items: readonly MarketItem[] | undefined): ClosedHere[] {
  // as the order box asks (useSeat): a seat that has traded and holds nothing, or one whose position was cut
  const asked = !ctx?.dep.risk ? [] : (items ?? []).flatMap((it) => (it.seat && ordered(it.seat.seat?.seq) && (!it.seat.account.positions.length || wasCut(it.seat)) ? [{ it, view: it.seat, at: `${it.seat.address.toBase58()}:${it.seat.seat.seq}:${heldOf(it.seat)}` }] : []));
  const { data } = useSWR(asked.length ? ["seats-under", ...asked.map((x) => x.at)] : null, async () => new Map(await Promise.all(asked.map(async ({ view, at }) => {
    let one = looked.get(at);
    if (!one) {
      one = closedUnder(ctx!.conn, ctx!.dep.risk!.program, view, view.account.positions.length ? undefined : ctx!.lean.deployment.programs.percolator);
      looked.set(at, one); one.catch(() => looked.delete(at)); // a read that failed is asked again
    }
    return [at, await one] as const;
  }))), { revalidateOnFocus: false, revalidateIfStale: false, revalidateOnReconnect: false, errorRetryCount: 3 });
  const out = asked.flatMap(({ it, view, at }) => { const u = data?.get(at); return u && (!view.account.positions.length || u.two || u.forced) ? [{ it, under: u }] : []; });
  return out.length ? out : NONE;
}

const READ = "pco-closed-read", KEPT = 50, none: readonly string[] = [];
const readList = (): readonly string[] => { try { const x: unknown = JSON.parse(window.localStorage.getItem(READ) ?? "[]"); return Array.isArray(x) ? x.filter((s) => typeof s === "string") : none; } catch { return none; } };
/** The closes whose notice was followed, by transaction: somebody who lost everything has nothing left to do there, and the header must not call for them for ever. The portfolio keeps its line */
export function useReadCloses(): [(sig: string) => boolean, (sig: string) => void] {
  const [seen, setSeen] = useState(readList);
  const mark = useCallback((sig: string) => { const next = [sig, ...readList().filter((x) => x !== sig)].slice(0, KEPT); setSeen(next); try { window.localStorage.setItem(READ, JSON.stringify(next)); } catch { /* until the next load */ } }, []);
  return [(sig) => seen.includes(sig), mark];
}

/** the order box's sentence for it */
export const underLine = (it: MarketItem, u: Closed, per: Per): string => underText(u, closeLineOf({ ...it, bySeat: true }), per, it.asset ?? "units", closingOf(it));
